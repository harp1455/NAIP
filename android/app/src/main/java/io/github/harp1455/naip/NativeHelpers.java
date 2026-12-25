package io.github.harp1455.naip;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 플러그인들이 같이 쓰는 작은 도우미. Android API 를 쓰지 않아 데스크톱 JVM 에서 시험한다
 * (tests/java/NativeHelpersCheck.java, tests/native-helpers.test.ts).
 */
final class NativeHelpers {

    private NativeHelpers() {}

    /** GitHub 자산의 digest("sha256:…") 또는 16진수 64자 → 소문자 16진수. 알아볼 수 없으면 null (확인하지 않음) */
    static String expectedSha256(String digest) {
        if (digest == null) return null;
        String s = digest.trim().toLowerCase(Locale.ROOT);
        if (s.startsWith("sha256:")) s = s.substring(7);
        return s.matches("[0-9a-f]{64}") ? s : null;
    }

    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }

    /** 파일의 SHA-256 (소문자 16진수). 읽지 못하면 null */
    static String sha256Of(File file) {
        try (InputStream in = new FileInputStream(file)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] chunk = new byte[65536];
            for (int n; (n = in.read(chunk)) > 0;) md.update(chunk, 0, n);
            return hex(md.digest());
        } catch (Exception e) {
            return null;
        }
    }

    static boolean isRedirect(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    /** 업데이트 확인의 리다이렉트는 GitHub API 안에서만 따라간다 (토큰을 다른 곳으로 보내지 않게) */
    static boolean isGithubApi(String url) {
        return url != null && url.startsWith("https://api.github.com/");
    }

    /** 저장 공간이 모자라 실패했는지 (ENOSPC — 예외 메시지는 기기 언어와 무관하게 이 말을 담는다) */
    static boolean isNoSpace(Throwable e) {
        Throwable t = e;
        for (int depth = 0; t != null && depth < 8; depth++, t = t.getCause()) {
            String m = t.getMessage();
            if (m != null && (m.contains("ENOSPC") || m.contains("No space left"))) return true;
        }
        return false;
    }

    /** dir 바로 아래에서 maxAgeMs 보다 오래된 파일을 지운다. 지운 개수 */
    static int pruneOlderThan(File dir, long now, long maxAgeMs) {
        File[] list = dir != null ? dir.listFiles() : null;
        if (list == null) return 0;
        int gone = 0;
        for (File f : list) {
            if (f.isFile() && now - f.lastModified() > maxAgeMs && f.delete()) gone++;
        }
        return gone;
    }

    /**
     * 일이 없으면 스레드를 놓는 풀 (threads 개까지, 넣은 순서대로 꺼낸다 — 1이면 한 줄로 차례대로).
     * 액티비티가 다시 만들어지면 새 플러그인이 새 풀을 만드는데, 옛 풀의 스레드가 남지 않는다. shutdown 은 하지 않는다:
     * 액티비티가 없어지는 사이에 이미 줄 선 플러그인 호출이 거절(RejectedExecutionException)되면 Capacitor 가 그 예외를
     * 다시 던져 앱이 죽는다 (Bridge.callPluginMethod)
     */
    static ExecutorService idlePool(int threads, long keepAliveMs) {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(threads, threads, keepAliveMs, TimeUnit.MILLISECONDS, new LinkedBlockingQueue<>());
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }
}
