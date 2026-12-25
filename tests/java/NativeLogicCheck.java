package io.github.harp1455.naip;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * NativeLogic을 데스크톱 JVM에서 돌린다 (tests/native-logic.test.ts가 javac로 빌드해 부른다).
 *   names  — 표준 입력의 줄마다(base64 UTF-8) "cleanSegment cleanFileSegment cleanPath"를 base64로 한 줄씩
 *   sql    — 줄마다(base64) "바뀐 행 수를 돌려주는지(1/0) 첫 낱말"
 *   capped — 응답 본문 한도 시나리오. 실패하면 이유를 찍고 1로 끝난다
 */
public final class NativeLogicCheck {

    static String b64(String s) {
        return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }

    static String unb64(String s) {
        return new String(Base64.getDecoder().decode(s), StandardCharsets.UTF_8);
    }

    /** 한 번에 조금씩만 돌려주는 스트림 (네트워크처럼) */
    static InputStream trickle(byte[] data, int step) {
        return new ByteArrayInputStream(data) {
            @Override
            public synchronized int read(byte[] b, int off, int len) {
                return super.read(b, off, Math.min(len, step));
            }
        };
    }

    static void expect(boolean ok, String what) {
        if (!ok) {
            System.out.println(what);
            System.exit(1);
        }
    }

    static void capped() throws Exception {
        byte[] small = new byte[1000];
        NativeLogic.Capped a = NativeLogic.readCapped(trickle(small, 300), 4096);
        expect(!a.truncated && a.bytes.length == 1000, "한도 안: 다 읽고 잘리지 않아야 함");

        byte[] exact = new byte[4096];
        NativeLogic.Capped b = NativeLogic.readCapped(trickle(exact, 1024), 4096);
        expect(!b.truncated && b.bytes.length == 4096, "한도와 같은 크기: 잘리지 않아야 함");

        byte[] big = new byte[10000];
        for (int i = 0; i < big.length; i++) big[i] = (byte) i;
        NativeLogic.Capped c = NativeLogic.readCapped(trickle(big, 3000), 4096);
        expect(c.truncated, "한도를 넘으면 truncated");
        expect(c.bytes.length <= 4096, "한도보다 많이 담지 않아야 함: " + c.bytes.length);
        for (int i = 0; i < c.bytes.length; i++) expect(c.bytes[i] == (byte) i, "앞부분은 순서 그대로");

        NativeLogic.Capped d = NativeLogic.readCapped(new ByteArrayInputStream(new byte[0]), 4096);
        expect(!d.truncated && d.bytes.length == 0, "빈 본문");
    }

    public static void main(String[] args) throws Exception {
        String cmd = args.length > 0 ? args[0] : "";
        if (cmd.equals("capped")) {
            capped();
            return;
        }
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        StringBuilder out = new StringBuilder();
        for (String line; (line = in.readLine()) != null;) {
            String s = unb64(line);
            if (cmd.equals("names")) {
                out.append(b64(NativeLogic.cleanSegment(s))).append(' ');
                out.append(b64(NativeLogic.cleanFileSegment(s))).append(' ');
                out.append(b64(NativeLogic.cleanPath(s))).append('\n');
            } else if (cmd.equals("sql")) {
                out.append(NativeLogic.changesRows(s) ? '1' : '0').append(' ').append(NativeLogic.sqlHead(s)).append('\n');
            } else {
                System.out.println("unknown command: " + cmd);
                System.exit(2);
            }
        }
        System.out.print(out);
    }
}
