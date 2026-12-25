package io.github.harp1455.naip;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 플러그인의 순수 로직 — Android API를 쓰지 않아 데스크톱 JVM에서 시험한다 (tests/java/NativeLogicCheck.java,
 * tests/native-logic.test.ts). 내보내기 이름 정리(NaipNativePlugin), SQL 문장 종류(NaipStoragePlugin),
 * 응답 본문 한도(NaipNativePlugin.httpRequest).
 */
final class NativeLogic {

    private NativeLogic() {}

    // ── 내보내기 이름 (src/lib/native.ts cleanExportSegment·cleanExportFileName과 같은 규칙) ──

    private static final Pattern FORBIDDEN = Pattern.compile("[\\\\/:*?\"<>|\\u0000-\\u001f]");
    /** 앞뒤 점·공백 — JS 정규식의 공백과 같게: Java의 공백 클래스는 ASCII뿐이라 NBSP·전각 공백 등을 더한다 */
    private static final String SPACE = "\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
    private static final Pattern EDGES = Pattern.compile("^[." + SPACE + "]+|[." + SPACE + "]+$");
    private static final Pattern EXTENSION = Pattern.compile("\\.[A-Za-z0-9]{1,6}$");
    /**
     * 이름 한 단계의 한도 (UTF-8 바이트) — src/lib/native.ts EXPORT_NAME_BYTES와 같다 (테스트가 둘을 비교한다).
     * 앱이 계획한 이름(template.ts sanitizeName, 200바이트)은 잘리지 않고, 255바이트 한도에서 확장자와
     * 대기 중 파일의 ".pending-…-" 몫이 남는다
     */
    static final int NAME_BYTES = 200;

    /** 앞에서부터 UTF-8 maxBytes 안에 드는 만큼 (코드 포인트를 쪼개지 않음) */
    static String utf8Prefix(String s, int maxBytes) {
        int bytes = 0;
        int i = 0;
        while (i < s.length()) {
            int cp = s.codePointAt(i);
            int b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
            if (bytes + b > maxBytes) break;
            bytes += b;
            i += Character.charCount(cp);
        }
        return s.substring(0, i);
    }

    /** 폴더 이름 한 단계 정리 — 금지 문자 → _, 앞뒤 점·공백, 200바이트. 비면 "" */
    static String cleanSegment(String name) {
        if (name == null) return "";
        String s = EDGES.matcher(FORBIDDEN.matcher(name).replaceAll("_")).replaceAll("");
        return EDGES.matcher(utf8Prefix(s, NAME_BYTES)).replaceAll("");
    }

    /** 파일 이름 정리 — cleanSegment와 같되, 길면 확장자는 남기고 앞부분만 줄인다 */
    static String cleanFileSegment(String name) {
        if (name == null) return "";
        String s = EDGES.matcher(FORBIDDEN.matcher(name).replaceAll("_")).replaceAll("");
        Matcher ext = EXTENSION.matcher(s);
        if (!ext.find() || ext.start() == 0) return EDGES.matcher(utf8Prefix(s, NAME_BYTES)).replaceAll("");
        return EDGES.matcher(utf8Prefix(s.substring(0, ext.start()), NAME_BYTES)).replaceAll("") + ext.group();
    }

    /** "a/b/c" → 단계마다 정리하고 빈 단계(.. 포함)는 뺀다 */
    static String cleanPath(String path) {
        StringBuilder out = new StringBuilder();
        for (String seg : path.split("/")) {
            String c = cleanSegment(seg);
            if (c.isEmpty()) continue;
            if (out.length() > 0) out.append('/');
            out.append(c);
        }
        return out.toString();
    }

    // ── SQL 문장 종류 ──

    /** 첫 낱말(대문자) — 앞의 공백과 주석(-- 줄, 블록 주석)은 건너뛴다 */
    static String sqlHead(String sql) {
        int i = 0;
        int n = sql.length();
        while (i < n) {
            char c = sql.charAt(i);
            if (Character.isWhitespace(c)) i++;
            else if (sql.startsWith("--", i)) {
                int nl = sql.indexOf('\n', i);
                i = nl < 0 ? n : nl + 1;
            } else if (sql.startsWith("/*", i)) {
                int close = sql.indexOf("*/", i + 2);
                i = close < 0 ? n : close + 2;
            } else break;
        }
        int end = i;
        while (end < n && Character.isLetter(sql.charAt(end))) end++;
        return sql.substring(i, end).toUpperCase(Locale.ROOT);
    }

    /** 바뀐 행 수를 돌려주는 문장 (executeUpdateDelete로 실행) — 그 밖은 execSQL이고 0행 */
    static boolean changesRows(String sql) {
        String h = sqlHead(sql);
        return h.equals("INSERT") || h.equals("REPLACE") || h.equals("UPDATE") || h.equals("DELETE");
    }

    // ── 응답 본문 한도 ──

    static final class Capped {

        final byte[] bytes;
        /** 한도를 넘어 뒤를 버렸다 — 받은 것만으로는 온전한 응답이 아니다 */
        final boolean truncated;

        Capped(byte[] bytes, boolean truncated) {
            this.bytes = bytes;
            this.truncated = truncated;
        }
    }

    /** 최대 max 바이트까지 읽는다. 더 남아 있으면 그 앞에서 멈추고 truncated */
    static Capped readCapped(InputStream src, int max) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        for (int n; (n = src.read(chunk)) > 0;) {
            if (buf.size() + n > max) return new Capped(buf.toByteArray(), true);
            buf.write(chunk, 0, n);
        }
        return new Capped(buf.toByteArray(), false);
    }
}
