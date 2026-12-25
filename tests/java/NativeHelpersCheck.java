package io.github.harp1455.naip;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * NativeHelpers(업데이트 파일 확인, 리다이렉트, 캐시 치우기, 쉬면 스레드를 놓는 풀)를 데스크톱 JVM 에서 돌려 본다
 * (tests/native-helpers.test.ts 가 javac 로 빌드해 시나리오 하나씩 실행). 실패하면 이유를 찍고 1로 끝난다.
 */
public final class NativeHelpersCheck {

    private static void check(boolean ok, String why) {
        if (!ok) {
            System.out.println(why);
            System.exit(1);
        }
    }

    static void sha256() throws Exception {
        String abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        check(abc.equals(NativeHelpers.expectedSha256("sha256:" + abc.toUpperCase())), "digest 'sha256:…' → 소문자 16진수");
        check(abc.equals(NativeHelpers.expectedSha256(abc)), "16진수만 줘도 된다");
        check(NativeHelpers.expectedSha256(null) == null, "없으면 null");
        check(NativeHelpers.expectedSha256("sha256:xyz") == null, "알아볼 수 없으면 null (확인하지 않음)");
        check(NativeHelpers.expectedSha256("sha512:" + abc) == null, "다른 알고리즘은 받지 않는다");
        File f = File.createTempFile("naip-sha", ".bin");
        try {
            try (FileOutputStream out = new FileOutputStream(f)) {
                out.write("abc".getBytes(StandardCharsets.UTF_8));
            }
            check(abc.equals(NativeHelpers.sha256Of(f)), "파일의 SHA-256: " + NativeHelpers.sha256Of(f));
        } finally {
            f.delete();
        }
        check(NativeHelpers.sha256Of(new File(f.getPath() + ".none")) == null, "읽지 못하면 null");
        check("00ff10".equals(NativeHelpers.hex(new byte[] { 0, (byte) 0xff, 0x10 })), "hex");
    }

    static void redirects() {
        check(NativeHelpers.isRedirect(301) && NativeHelpers.isRedirect(302) && NativeHelpers.isRedirect(307) && NativeHelpers.isRedirect(308), "301·302·307·308은 리다이렉트");
        check(!NativeHelpers.isRedirect(200) && !NativeHelpers.isRedirect(304) && !NativeHelpers.isRedirect(404), "200·304·404는 아니다");
        check(NativeHelpers.isGithubApi("https://api.github.com/repositories/123/releases/latest"), "GitHub API 안은 따라간다");
        check(!NativeHelpers.isGithubApi("https://api.github.com.evil.example/x"), "비슷한 이름의 다른 호스트는 따라가지 않는다");
        check(!NativeHelpers.isGithubApi("http://api.github.com/x"), "http는 따라가지 않는다");
        check(!NativeHelpers.isGithubApi("https://example.com/"), "다른 곳으로는 따라가지 않는다 (토큰이 새지 않게)");
        check(!NativeHelpers.isGithubApi(null), "Location이 없으면 따라가지 않는다");
    }

    static void noSpace() {
        check(NativeHelpers.isNoSpace(new IOException("write failed: ENOSPC (No space left on device)")), "ENOSPC");
        check(NativeHelpers.isNoSpace(new IllegalStateException("save failed", new IOException("No space left on device"))), "원인 안의 ENOSPC");
        check(!NativeHelpers.isNoSpace(new IOException("Permission denied")), "다른 오류는 아니다");
        check(!NativeHelpers.isNoSpace(new IOException((String) null)), "메시지가 없어도 된다");
    }

    static void prune() throws Exception {
        File dir = Files.createTempDirectory("naip-share").toFile();
        try {
            long now = System.currentTimeMillis();
            File old = new File(dir, "old.png");
            File fresh = new File(dir, "fresh.png");
            Files.write(old.toPath(), new byte[] { 1 });
            Files.write(fresh.toPath(), new byte[] { 2 });
            check(old.setLastModified(now - 25L * 60 * 60 * 1000), "setLastModified");
            check(fresh.setLastModified(now - 60L * 1000), "setLastModified");
            int gone = NativeHelpers.pruneOlderThan(dir, now, 24L * 60 * 60 * 1000);
            check(gone == 1 && !old.exists() && fresh.exists(), "하루 지난 것만 지운다 (gone=" + gone + ")");
            check(NativeHelpers.pruneOlderThan(new File(dir, "none"), now, 0) == 0, "폴더가 없어도 된다");
        } finally {
            for (File f : dir.listFiles()) f.delete();
            dir.delete();
        }
    }

    static void idlePool() throws Exception {
        ExecutorService pool = NativeHelpers.idlePool(1, 100);
        List<Integer> order = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch done = new CountDownLatch(50);
        for (int i = 0; i < 50; i++) {
            final int n = i;
            pool.execute(() -> {
                order.add(n);
                done.countDown();
            });
        }
        check(done.await(5, TimeUnit.SECONDS), "일이 끝나야 한다");
        for (int i = 0; i < 50; i++) check(order.get(i) == i, "한 줄 풀은 넣은 순서대로: " + order);
        // 쉬면 스레드를 놓는다 (예전 newSingleThreadExecutor·newFixedThreadPool 은 끝까지 쥐고 있었다)
        long until = System.currentTimeMillis() + 3000;
        while (((ThreadPoolExecutor) pool).getPoolSize() > 0 && System.currentTimeMillis() < until) Thread.sleep(20);
        check(((ThreadPoolExecutor) pool).getPoolSize() == 0, "쉬는 동안 스레드가 남았다: " + ((ThreadPoolExecutor) pool).getPoolSize());
        // 놓은 뒤에도 새 일을 받는다 (닫지 않으므로 거절하지 않는다)
        CountDownLatch again = new CountDownLatch(1);
        pool.execute(again::countDown);
        check(again.await(5, TimeUnit.SECONDS), "스레드를 놓은 뒤에도 일을 받아야 한다");

        ExecutorService two = NativeHelpers.idlePool(2, 100);
        CountDownLatch both = new CountDownLatch(2);
        CountDownLatch release = new CountDownLatch(1);
        for (int i = 0; i < 2; i++) {
            two.execute(() -> {
                both.countDown();
                try {
                    release.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {}
            });
        }
        check(both.await(5, TimeUnit.SECONDS), "둘까지는 함께 돈다");
        release.countDown();
        pool.shutdown();
        two.shutdown();
    }

    public static void main(String[] args) throws Exception {
        String name = args.length > 0 ? args[0] : "";
        switch (name) {
            case "sha256":
                sha256();
                break;
            case "redirects":
                redirects();
                break;
            case "noSpace":
                noSpace();
                break;
            case "prune":
                prune();
                break;
            case "idlePool":
                idlePool();
                break;
            default:
                System.out.println("unknown scenario " + name);
                System.exit(1);
        }
    }
}
