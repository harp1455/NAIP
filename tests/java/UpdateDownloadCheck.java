package io.github.harp1455.naip;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

/**
 * UpdateDownload(업데이트 APK 받기, 끊기면 이어 받기)를 데스크톱 JVM 에서 돌려 본다 (tests/update-download.test.ts 가
 * javac 로 빌드해 시나리오 하나씩 실행). 저장소는 가짜 연결(Server)이 흉내 낸다 — 요청 헤더(Range·If-Range)를 보고
 * 실제 서버처럼 200·206·416 을 주고, 정한 바이트 뒤에 연결을 끊는다. 실패하면 이유를 찍고 1로 끝난다.
 */
public final class UpdateDownloadCheck {

    private static void check(boolean ok, String why) {
        if (!ok) {
            System.out.println(why);
            System.exit(1);
        }
    }

    static final String URL_GITHUB = "https://github.com/o/NAIP/releases/download/build-99/NAIP-b99.apk";
    static final String URL_CDN = "https://release-assets.example/NAIP-b99.apk?sig=1";

    /** 받은 요청 하나 */
    static final class Request {
        final String url;
        final Map<String, String> headers = new HashMap<>();

        Request(String url) {
            this.url = url;
        }
    }

    /** 가짜 저장소 — GitHub 주소는 CDN 으로 보내고(302), CDN 은 body 를 준다 */
    static final class Server implements UpdateDownload.Opener {
        byte[] body;
        String etag;
        boolean honorRange = true;
        /** 이번 응답을 이만큼 보낸 뒤 끊는다 (-1: 끊지 않음) */
        int cutAfter = -1;
        /** 끊을 때 던질 예외 (null 이면 예외 없이 일찍 끝냄) */
        IOException cutWith = new IOException("unexpected end of stream");
        /** 500 처럼 받을 수 없는 응답을 준다 (0: 정상) */
        int failWith = 0;
        final List<Request> requests = new ArrayList<>();
        long served = 0;

        @Override
        public HttpURLConnection open(String url, String token) throws Exception {
            Conn c = new Conn(this, url);
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            return c;
        }

        Request last() {
            return requests.get(requests.size() - 1);
        }

        /** CDN(파일을 주는 곳)으로 간 요청만 */
        List<Request> fileRequests() {
            List<Request> out = new ArrayList<>();
            for (Request r : requests) if (r.url.equals(URL_CDN)) out.add(r);
            return out;
        }
    }

    static final class Conn extends HttpURLConnection {
        private final Server server;
        private boolean responded;
        private int status;
        private final Map<String, String> response = new HashMap<>();
        private long length = -1;
        private InputStream stream;

        Conn(Server server, String url) throws Exception {
            super(new URL(url));
            this.server = server;
        }

        @Override
        public void connect() {}

        @Override
        public void disconnect() {}

        @Override
        public boolean usingProxy() {
            return false;
        }

        private void respond() {
            if (responded) return;
            responded = true;
            Request req = new Request(getURL().toString());
            for (String name : new String[] { "Authorization", "Range", "If-Range", "Accept-Encoding" }) {
                String v = getRequestProperty(name);
                if (v != null) req.headers.put(name, v);
            }
            server.requests.add(req);
            if (req.url.equals(URL_GITHUB)) {
                status = 302;
                response.put("location", URL_CDN);
                return;
            }
            if (server.failWith != 0) {
                status = server.failWith;
                return;
            }
            byte[] body = server.body;
            if (server.etag != null) response.put("etag", server.etag);
            String range = req.headers.get("Range");
            String ifRange = req.headers.get("If-Range");
            int from = 0;
            if (range != null && server.honorRange && (ifRange == null || ifRange.equals(server.etag))) {
                from = Integer.parseInt(range.replaceAll("^bytes=(\\d+)-$", "$1"));
                if (from >= body.length) {
                    status = 416;
                    response.put("content-range", "bytes */" + body.length);
                    return;
                }
                status = 206;
                response.put("content-range", "bytes " + from + "-" + (body.length - 1) + "/" + body.length);
            } else {
                status = 200;
            }
            length = body.length - from;
            int end = server.cutAfter >= 0 ? Math.min(body.length, from + server.cutAfter) : body.length;
            stream = new Cut(server, body, from, end, end < body.length ? server.cutWith : null);
        }

        @Override
        public int getResponseCode() {
            respond();
            return status;
        }

        @Override
        public String getHeaderField(String name) {
            respond();
            return response.get(name.toLowerCase());
        }

        @Override
        public long getContentLengthLong() {
            respond();
            return length;
        }

        @Override
        public InputStream getInputStream() throws IOException {
            respond();
            if (stream == null) throw new IOException("no body (" + status + ")");
            return stream;
        }
    }

    /** data[from, end) 를 주고, 끝에서 fail 을 던진다 (null 이면 그냥 끝) */
    static final class Cut extends InputStream {
        private final Server server;
        private final byte[] data;
        private int pos;
        private final int end;
        private final IOException fail;

        Cut(Server server, byte[] data, int from, int end, IOException fail) {
            this.server = server;
            this.data = data;
            this.pos = from;
            this.end = end;
            this.fail = fail;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (pos >= end) {
                if (fail != null) throw fail;
                return -1;
            }
            int n = Math.min(len, Math.min(end - pos, 7000));
            System.arraycopy(data, pos, b, off, n);
            pos += n;
            server.served += n;
            return n;
        }
    }

    static byte[] bytes(int n, long seed) {
        byte[] b = new byte[n];
        new Random(seed).nextBytes(b);
        return b;
    }

    static String sha(byte[] b) throws Exception {
        return NativeHelpers.hex(MessageDigest.getInstance("SHA-256").digest(b));
    }

    static File apkIn(File dir) {
        return new File(dir, "NAIP-update.apk");
    }

    /** 받기 — 실패하면 그 예외, 됐으면 null */
    static Exception run(Server s, String token, String sha256, File apk, List<long[]> progress) {
        try {
            UpdateDownload.download(s, URL_GITHUB, token, sha256, apk, (r, t) -> {
                if (progress != null) progress.add(new long[] { r, t });
            });
            return null;
        } catch (Exception e) {
            return e;
        }
    }

    static String code(Exception e) {
        return e instanceof UpdateDownload.Failure ? ((UpdateDownload.Failure) e).code : e == null ? "ok" : e.getClass().getSimpleName();
    }

    /** 끊기면 받은 만큼 남기고, 다시 받으면 Range·If-Range 로 받던 데서 잇는다 — 이은 파일도 SHA-256 을 처음부터 견준다 */
    static void resume(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(300_000, 1);
        s.etag = "\"0x8DC1\"";
        s.cutAfter = 100_000;
        Exception first = run(s, null, sha(s.body), apk, null);
        check(first instanceof IOException, "끊기면 연결 오류를 그대로 던진다: " + code(first));
        File part = UpdateDownload.partOf(apk);
        check(part.isFile() && part.length() == 100_000, "받은 만큼 남긴다: " + part.length());
        check(UpdateDownload.tagOf(apk).isFile(), "어떤 파일을 받던 것인지(ETag) 남긴다");
        check(!apk.exists(), "덜 받은 파일을 설치 파일로 두지 않는다");
        check("identity".equals(s.fileRequests().get(0).headers.get("Accept-Encoding")), "압축하지 않은 그대로 받는다");

        s.cutAfter = -1;
        s.served = 0;
        List<long[]> progress = new ArrayList<>();
        Exception second = run(s, null, sha(s.body), apk, progress);
        check(second == null, "이어 받아 끝난다: " + code(second) + " " + second);
        Request r = s.last();
        check("bytes=100000-".equals(r.headers.get("Range")), "받던 데서 잇는다: " + r.headers.get("Range"));
        check("\"0x8DC1\"".equals(r.headers.get("If-Range")), "그사이 바뀌었는지 ETag 로 묻는다: " + r.headers.get("If-Range"));
        check(s.served == 200_000, "남은 것만 받는다: " + s.served);
        check(!progress.isEmpty() && progress.get(0)[0] > 100_000 && progress.get(0)[1] == 300_000, "진행률은 받던 데서 잇는다");
        check(Arrays.equals(Files.readAllBytes(apk.toPath()), s.body), "이은 파일이 원래 파일과 같다");
        check(!part.exists() && !UpdateDownload.tagOf(apk).exists(), "다 받으면 받던 파일과 그 정보를 치운다");
    }

    /** 그사이 서버의 파일이 바뀌었다 (If-Range 가 맞지 않음) — 서버가 전체를 보내고, 처음부터 다시 쓴다 */
    static void changed(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(200_000, 2);
        s.etag = "\"v1\"";
        s.cutAfter = 50_000;
        // 릴리스가 SHA-256 을 주지 않으면 ETag 로만 잇는다
        check(run(s, null, null, apk, null) instanceof IOException, "끊긴다");
        s.body = bytes(220_000, 3);
        s.etag = "\"v2\"";
        s.cutAfter = -1;
        Exception e = run(s, null, null, apk, null);
        check(e == null, "새 파일을 처음부터 받는다: " + code(e));
        check("\"v1\"".equals(s.last().headers.get("If-Range")), "받던 파일의 ETag 로 물었다");
        check(Arrays.equals(Files.readAllBytes(apk.toPath()), s.body), "옛 조각을 섞지 않는다");
    }

    /** 서버가 Range 를 무시하고 200 으로 전체를 보내도 처음부터 다시 쓴다 */
    static void ignored(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(150_000, 4);
        s.etag = null;
        s.cutAfter = 60_000;
        String sha = sha(s.body);
        check(run(s, null, sha, apk, null) instanceof IOException, "끊긴다");
        s.honorRange = false;
        s.cutAfter = -1;
        Exception e = run(s, null, sha, apk, null);
        check(e == null, "끝난다: " + code(e));
        check("bytes=60000-".equals(s.last().headers.get("Range")), "SHA-256 이 있으면 ETag 없이도 잇기를 청한다");
        check(s.last().headers.get("If-Range") == null, "ETag 가 없으면 If-Range 를 보내지 않는다");
        check(Arrays.equals(Files.readAllBytes(apk.toPath()), s.body), "처음부터 다시 쓴다");
    }

    /** 이은 파일이 릴리스의 SHA-256 과 다르면(그사이 바뀐 파일의 뒷부분) 설치 파일로 두지 않고, 남긴 것도 지운다 */
    static void mismatch(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(150_000, 5);
        s.etag = null;
        s.cutAfter = 60_000;
        String sha = sha(s.body);
        check(run(s, null, sha, apk, null) instanceof IOException, "끊긴다");
        s.body = bytes(150_000, 6);
        s.cutAfter = -1;
        Exception e = run(s, null, sha, apk, null);
        check("DIGEST_MISMATCH".equals(code(e)), "다르면 거절한다: " + code(e));
        check(!apk.exists() && !UpdateDownload.partOf(apk).exists() && !UpdateDownload.tagOf(apk).exists(), "남긴 것도 지운다");
        e = run(s, null, sha, apk, null);
        check(s.last().headers.get("Range") == null, "다음에는 처음부터 받는다");
        check("DIGEST_MISMATCH".equals(code(e)), "처음부터 받아도 다르면 거절한다");
    }

    /** 다른 릴리스 파일을 받다 만 것, 맞춰 볼 것(SHA-256·ETag)이 없는 것은 잇지 않는다 */
    static void fresh(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(120_000, 7);
        s.etag = "\"a\"";
        s.cutAfter = 40_000;
        check(run(s, null, sha(bytes(10, 99)), apk, null) instanceof IOException, "끊긴다");
        s.cutAfter = -1;
        Exception e = run(s, null, sha(s.body), apk, null);
        check(e == null, "끝난다: " + code(e));
        check(s.last().headers.get("Range") == null, "다른 릴리스 파일의 조각에는 잇지 않는다");

        apk.delete();
        Server bare = new Server();
        bare.body = bytes(120_000, 8);
        bare.etag = null;
        bare.cutAfter = 40_000;
        check(run(bare, null, null, apk, null) instanceof IOException, "끊긴다");
        bare.cutAfter = -1;
        e = run(bare, null, null, apk, null);
        check(e == null, "끝난다: " + code(e));
        check(bare.last().headers.get("Range") == null, "SHA-256 도 ETag 도 없으면 잇지 않는다");
        check(Arrays.equals(Files.readAllBytes(apk.toPath()), bare.body), "처음부터 받는다");
    }

    /** 예외 없이 덜 온 채 끝나면 INCOMPLETE — 받은 만큼은 남겨 다음에 잇는다. 이을 데가 없으면(416) 처음부터 받는다 */
    static void incomplete(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(100_000, 9);
        s.etag = "\"e\"";
        s.cutAfter = 30_000;
        s.cutWith = null;
        String sha = sha(s.body);
        Exception e = run(s, null, sha, apk, null);
        check("INCOMPLETE".equals(code(e)), "덜 왔다: " + code(e));
        check(UpdateDownload.partOf(apk).length() == 30_000, "받은 만큼 남긴다");
        s.cutAfter = -1;
        check(run(s, null, sha, apk, null) == null, "이어 받는다");
        check("bytes=30000-".equals(s.last().headers.get("Range")), "받던 데서 잇는다");

        // 받던 파일이 이미 끝까지 있다 (옮기기 전에 앱이 죽음) — 서버는 416, 처음부터 받는다
        apk.delete();
        Files.write(UpdateDownload.partOf(apk).toPath(), s.body);
        UpdateDownload.writeTag(UpdateDownload.tagOf(apk), sha, "\"e\"");
        int before = s.requests.size();
        e = run(s, null, sha, apk, null);
        check(e == null, "416 뒤 처음부터 받아 끝난다: " + code(e));
        List<Request> after = s.requests.subList(before, s.requests.size());
        check(after.size() == 4, "잇기 요청과 처음부터 요청 (각각 리다이렉트 포함): " + after.size());
        check(after.get(3).headers.get("Range") == null, "두 번째는 Range 없이");
        check(Arrays.equals(Files.readAllBytes(apk.toPath()), s.body), "파일이 맞다");

        // 서버의 잠깐 오류(5xx)면 받은 만큼은 남긴다, 못 받는 응답(4xx)이면 지운다
        apk.delete();
        s.cutAfter = 30_000;
        s.cutWith = new IOException("reset");
        check(run(s, null, sha, apk, null) instanceof IOException, "끊긴다");
        s.failWith = 503;
        check("DOWNLOAD_HTTP".equals(code(run(s, null, sha, apk, null))), "503");
        check(UpdateDownload.partOf(apk).length() == 30_000, "5xx 는 남긴다");
        s.failWith = 404;
        check("DOWNLOAD_HTTP".equals(code(run(s, null, sha, apk, null))), "404");
        check(!UpdateDownload.partOf(apk).exists(), "4xx 는 지운다");
    }

    /** 저장 공간이 모자라 끊기면 남긴 것을 지운다 (자리를 돌려준다) */
    static void noSpace(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(100_000, 10);
        s.etag = "\"s\"";
        s.cutAfter = 30_000;
        s.cutWith = new IOException("write failed: ENOSPC (No space left on device)");
        Exception e = run(s, null, sha(s.body), apk, null);
        check(e instanceof IOException, "그대로 던진다: " + code(e));
        check(!UpdateDownload.partOf(apk).exists() && !UpdateDownload.tagOf(apk).exists(), "저장 공간 부족이면 지운다");
    }

    /** 토큰은 처음 요청(GitHub)에만, 잇기 헤더는 리다이렉트 뒤 요청에도 */
    static void redirect(File dir) throws Exception {
        File apk = apkIn(dir);
        Server s = new Server();
        s.body = bytes(80_000, 11);
        s.etag = "\"r\"";
        s.cutAfter = 20_000;
        check(run(s, "secret", sha(s.body), apk, null) instanceof IOException, "끊긴다");
        s.cutAfter = -1;
        check(run(s, "secret", sha(s.body), apk, null) == null, "끝난다");
        for (Request r : s.requests) {
            boolean github = r.url.equals(URL_GITHUB);
            check(github == "Bearer secret".equals(r.headers.get("Authorization")), "토큰은 GitHub 요청에만: " + r.url);
        }
        Request last = s.last();
        check(last.url.equals(URL_CDN) && "bytes=20000-".equals(last.headers.get("Range")), "리다이렉트 뒤에도 잇기를 청한다");
    }

    static void helpers() throws Exception {
        long[] r = UpdateDownload.contentRange("bytes 100-299/300");
        check(r != null && r[0] == 100 && r[1] == 299 && r[2] == 300, "Content-Range");
        r = UpdateDownload.contentRange("bytes 100-299/*");
        check(r != null && r[2] == -1, "전체를 모르면 -1");
        check(UpdateDownload.contentRange("bytes */300") == null && UpdateDownload.contentRange(null) == null, "알아볼 수 없으면 null");
        check(UpdateDownload.resumeFrom(200, null, 500) == 0, "200 은 처음부터");
        check(UpdateDownload.resumeFrom(206, "bytes 500-999/1000", 500) == 500, "206 은 받던 데서");
        check(UpdateDownload.resumeFrom(206, "bytes 400-999/1000", 500) == -1, "다른 곳부터 온 206 은 쓰지 않는다");
        check(UpdateDownload.resumeFrom(206, "bytes 0-999/1000", 0) == -1, "청하지 않은 206 은 쓰지 않는다");
        check(UpdateDownload.resumeFrom(404, null, 0) == -1, "오류 응답");
        check(UpdateDownload.totalSize(206, "bytes 500-999/1000", 500, 500) == 1000, "206 전체 크기");
        check(UpdateDownload.totalSize(206, "bytes 500-999/*", 500, 500) == 1000, "206 전체를 모르면 처음 + 길이");
        check(UpdateDownload.totalSize(200, null, 1000, 0) == 1000 && UpdateDownload.totalSize(200, null, -1, 0) == -1, "200 은 Content-Length");
        File dir = Files.createTempDirectory("naip-tag").toFile();
        try {
            File tag = new File(dir, "t");
            UpdateDownload.writeTag(tag, "key", "W/\"weak\"");
            check("".equals(UpdateDownload.readTag(tag, "key")), "약한 ETag 는 쓰지 않는다");
            UpdateDownload.writeTag(tag, "key", "\"strong\"");
            check("\"strong\"".equals(UpdateDownload.readTag(tag, "key")), "강한 ETag");
            check(UpdateDownload.readTag(tag, "other") == null, "다른 파일의 정보면 null");
            check(UpdateDownload.readTag(new File(dir, "none"), "key") == null, "없으면 null");
        } finally {
            for (File f : dir.listFiles()) f.delete();
            dir.delete();
        }
    }

    public static void main(String[] args) throws Exception {
        String name = args.length > 0 ? args[0] : "";
        File dir = Files.createTempDirectory("naip-update").toFile();
        try {
            switch (name) {
                case "resume":
                    resume(dir);
                    break;
                case "changed":
                    changed(dir);
                    break;
                case "ignored":
                    ignored(dir);
                    break;
                case "mismatch":
                    mismatch(dir);
                    break;
                case "fresh":
                    fresh(dir);
                    break;
                case "incomplete":
                    incomplete(dir);
                    break;
                case "noSpace":
                    noSpace(dir);
                    break;
                case "redirect":
                    redirect(dir);
                    break;
                case "helpers":
                    helpers();
                    break;
                default:
                    System.out.println("unknown scenario " + name);
                    System.exit(1);
            }
        } finally {
            File[] left = dir.listFiles();
            if (left != null) for (File f : left) f.delete();
            dir.delete();
        }
    }
}
