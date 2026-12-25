package io.github.harp1455.naip;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 업데이트 APK 받기 (NaipNativePlugin.downloadUpdate). Android API 를 쓰지 않아 데스크톱 JVM 에서 시험한다
 * (tests/java/UpdateDownloadCheck.java, tests/update-download.test.ts).
 * 받다 끊기면(앱을 벗어나 휴대폰이 앱을 얼림, 연결 끊김) 받은 만큼(.part)과 그 파일의 ETag(.part.tag)를 남겨 두고,
 * 다시 받을 때 Range 로 받던 데서 잇는다. If-Range(ETag) 덕에 그사이 서버의 파일이 바뀌었으면 서버가 처음부터 보낸다.
 * 다 받으면 크기와 SHA-256 을 확인한 뒤에만 옛 파일을 바꾼다 — 이어 받은 파일도 처음부터 끝까지 다시 견준다.
 */
final class UpdateDownload {

    /** 요청 하나를 연다 (https 만 — Accept·User-Agent·토큰은 여는 쪽이 붙인다) */
    interface Opener {
        HttpURLConnection open(String url, String token) throws Exception;
    }

    interface Progress {
        void update(long received, long total);
    }

    /** 업데이트 실패 — code 는 JS(src/stores/update.ts updateErrorText)가 한국어 문구로 바꾼다 */
    static final class Failure extends Exception {
        final String code;

        Failure(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    private static final Pattern CONTENT_RANGE = Pattern.compile("^\\s*bytes\\s+(\\d+)-(\\d+)/(\\d+|\\*)\\s*$");

    private UpdateDownload() {}

    static File partOf(File apk) {
        return new File(apk.getPath() + ".part");
    }

    static File tagOf(File apk) {
        return new File(apk.getPath() + ".part.tag");
    }

    /** 받다 만 파일과 그 정보를 지운다 */
    static void discardPart(File apk) {
        partOf(apk).delete();
        tagOf(apk).delete();
    }

    /** Content-Range "bytes 0-99/200" → {처음, 끝, 전체(모르면 -1)}. 알아볼 수 없으면 null */
    static long[] contentRange(String header) {
        if (header == null) return null;
        Matcher m = CONTENT_RANGE.matcher(header);
        if (!m.matches()) return null;
        try {
            long total = "*".equals(m.group(3)) ? -1 : Long.parseLong(m.group(3));
            return new long[] { Long.parseLong(m.group(1)), Long.parseLong(m.group(2)), total };
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * 받은 응답을 어디부터 쓸지 — 처음부터면 0, offset 에 이어 쓰면 offset, 쓸 수 없으면 -1.
     * 206 은 Content-Range 가 꼭 offset 부터일 때만 잇는다. 200 은 처음부터 (서버가 Range 를 무시했거나, If-Range 가 맞지 않아 전체를 보냄)
     */
    static long resumeFrom(int status, String contentRange, long offset) {
        if (status == 200) return 0;
        if (status != 206 || offset <= 0) return -1;
        long[] r = contentRange(contentRange);
        return r != null && r[0] == offset ? offset : -1;
    }

    /** 파일 전체 크기 — 206 은 Content-Range 의 "/" 뒤(모르면 처음 + 이번 길이), 200 은 Content-Length. 모르면 -1 */
    static long totalSize(int status, String contentRange, long contentLength, long start) {
        if (status != 206) return contentLength;
        long[] r = contentRange(contentRange);
        if (r != null && r[2] >= 0) return r[2];
        return contentLength >= 0 ? start + contentLength : -1;
    }

    /** 받다 만 파일의 ETag — tag 의 첫 줄이 key(같은 릴리스 파일)면 둘째 줄(ETag, 없었으면 ""), 아니면 null (잇지 않는다) */
    static String readTag(File tag, String key) {
        try {
            String[] lines = new String(Files.readAllBytes(tag.toPath()), StandardCharsets.UTF_8).split("\n", -1);
            return lines[0].equals(key) ? (lines.length > 1 ? lines[1].trim() : "") : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** If-Range 에는 강한 ETag 만 쓴다 (약한 W/"…" 는 서버가 받지 않는다) */
    static void writeTag(File tag, String key, String etag) throws IOException {
        String strong = etag != null && !etag.trim().startsWith("W/") && etag.indexOf('\n') < 0 ? etag.trim() : "";
        Files.write(tag.toPath(), (key + "\n" + strong).getBytes(StandardCharsets.UTF_8));
    }

    /**
     * url 에서 받아 apk 로 둔다. sha256(소문자 16진수, 모르면 null)을 주면 받은 파일이 같아야 한다.
     * 연결이 끊기면(IOException) 받은 만큼 남겨 두고 그 예외를 그대로 던진다 — 다음 부름이 받던 데서 잇는다.
     * 같은 릴리스 파일(SHA-256, 모르면 주소)을 받다 만 것이고 맞춰 볼 것(SHA-256 또는 ETag)이 있을 때만 잇는다.
     * 받은 것이 틀렸거나(Failure) 저장 공간이 모자라면 남긴 것을 지운다
     */
    static void download(Opener opener, String url, String token, String sha256, File apk, Progress progress) throws Exception {
        File part = partOf(apk);
        File tag = tagOf(apk);
        String key = sha256 != null ? sha256 : url;
        String etag = part.isFile() ? readTag(tag, key) : null;
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        long offset = 0;
        if (etag != null && (sha256 != null || !etag.isEmpty()) && digestInto(part, md)) {
            offset = part.length();
        } else {
            md.reset();
            discardPart(apk);
            etag = null;
        }
        HttpURLConnection c = null;
        boolean keep = false;
        boolean done = false;
        try {
            c = connect(opener, url, token, offset, etag);
            int status = c.getResponseCode();
            if (status == 416 && offset > 0) {
                // 이을 데가 없다 (그사이 파일이 짧아졌거나 이미 다 받음) — 처음부터 받는다
                c.disconnect();
                c = null;
                discardPart(apk);
                md.reset();
                offset = 0;
                c = connect(opener, url, token, 0, null);
                status = c.getResponseCode();
            }
            String range = c.getHeaderField("Content-Range");
            long start = resumeFrom(status, range, offset);
            if (start < 0) {
                // 서버의 잠깐 오류(5xx)면 받은 만큼은 남긴다
                keep = status >= 500;
                throw new Failure("DOWNLOAD_HTTP", "download failed (" + status + ")");
            }
            // 서버가 처음부터 보냈다 (Range 를 무시했거나, 그사이 파일이 바뀌어 If-Range 가 맞지 않음)
            if (start == 0 && offset > 0) md.reset();
            long total = totalSize(status, range, c.getContentLengthLong(), start);
            writeTag(tag, key, c.getHeaderField("ETag"));
            long received = start;
            long lastNotified = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part, start > 0)) {
                byte[] chunk = new byte[65536];
                for (int n; (n = in.read(chunk)) > 0;) {
                    out.write(chunk, 0, n);
                    md.update(chunk, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - lastNotified > 150) {
                        lastNotified = now;
                        progress.update(received, total);
                    }
                }
            }
            // 예외 없이 덜 온 채 끝났다 — 받은 만큼은 맞으니 남겨 두고 다음에 잇는다
            keep = total >= 0 && received < total;
            if (total >= 0 && received != total) throw new Failure("INCOMPLETE", "received " + received + " of " + total + " bytes");
            if (sha256 != null && !sha256.equals(NativeHelpers.hex(md.digest()))) {
                throw new Failure("DIGEST_MISMATCH", "SHA-256 does not match the release asset");
            }
            if (apk.exists() && !apk.delete()) throw new Failure("CACHE_DIR", "cannot replace the old download");
            if (!part.renameTo(apk)) throw new Failure("CACHE_DIR", "cannot move the download");
            tag.delete();
            done = true;
        } catch (IOException e) {
            // 연결이 끊겼다 (앱을 벗어나 얼었다 풀림, 시간 초과 등) — 받은 만큼 남긴다. 저장 공간이 모자라면 지운다
            keep = !NativeHelpers.isNoSpace(e);
            throw e;
        } finally {
            if (c != null) c.disconnect();
            if (!done && !keep) discardPart(apk);
        }
    }

    /** 리다이렉트를 따라가 받을 응답을 연다. offset 이 있으면 그 뒤만 달라고 한다 (Range, 있으면 If-Range: ETag) */
    private static HttpURLConnection connect(Opener opener, String url, String token, long offset, String etag) throws Exception {
        String current = url;
        for (int hop = 0; hop < 6; hop++) {
            // 토큰은 처음 요청(GitHub)에만 — 리다이렉트된 저장소 주소로는 보내지 않는다
            HttpURLConnection c = opener.open(current, hop == 0 ? token : null);
            // 압축하지 않은 그대로 — 바이트 범위와 Content-Length 가 파일 그대로여야 잇기와 크기 확인이 맞는다
            c.setRequestProperty("Accept-Encoding", "identity");
            if (offset > 0) {
                c.setRequestProperty("Range", "bytes=" + offset + "-");
                if (etag != null && !etag.isEmpty()) c.setRequestProperty("If-Range", etag);
            }
            int status;
            try {
                status = c.getResponseCode();
            } catch (Exception e) {
                c.disconnect();
                throw e;
            }
            if (status < 300 || status >= 400) return c;
            String location = c.getHeaderField("Location");
            c.disconnect();
            if (location == null) throw new Failure("DOWNLOAD_HTTP", "redirect without location (" + status + ")");
            current = new URL(new URL(current), location).toString();
        }
        throw new Failure("DOWNLOAD_HTTP", "too many redirects");
    }

    /** 파일 내용을 md 에 넣는다. 읽지 못하면 false */
    private static boolean digestInto(File file, MessageDigest md) {
        try (InputStream in = new FileInputStream(file)) {
            byte[] chunk = new byte[65536];
            for (int n; (n = in.read(chunk)) > 0;) md.update(chunk, 0, n);
            return true;
        } catch (IOException e) {
            return false;
        }
    }
}
