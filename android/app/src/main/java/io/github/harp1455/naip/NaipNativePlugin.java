package io.github.harp1455.naip;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.os.VibrationEffect;
import android.os.Vibrator;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.FileProvider;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;

/**
 * 웹뷰에서 할 수 없는 일을 맡는다 (src/lib/native.ts 와 짝):
 * - saveToGallery: MediaStore로 Pictures/NAIP[/하위폴더] 에 저장 (Android 10+ 는 권한 불필요)
 *   (Phase 5) path로 여러 단계 하위 폴더, overwrite로 이 앱이 만든 같은 파일을 덮어쓰기
 * - saveTextFile (Phase 5): 글 파일(내보내기 목록)을 Download/NAIP[/하위폴더] 에 저장
 *   — 안드로이드는 Pictures 아래에 사진이 아닌 파일을 넣지 못하게 하므로 다운로드 모음(MediaStore.Downloads)을 쓴다
 * - listSaved (Phase 5): 이 앱이 Pictures/NAIP 아래에 저장한 파일 경로 (내보내기 충돌 미리보기용)
 * - setKeepAwake: 대량 생성 중 화면 꺼짐 방지
 * - httpGet / installUpdate: GitHub 릴리스에서 새 APK를 확인·다운로드하고 설치 화면을 띄운다
 * - httpRequest: 외부 저장소(Cloudflare R2·S3) 요청. 서명은 JS(src/remote/sigv4.ts)가 하고 여기서는 받은 헤더를 그대로 보낸다.
 *   헤더·본문은 로그에 남기지 않고, 실패 문구에는 예외 종류만 넣는다 (Authorization 헤더가 새지 않게)
 * - delay: 백그라운드에서도 늦어지지 않는 타이머 (장 사이 간격)
 * - copyImage: 이미지를 캐시에 쓰고 그 content:// 주소를 클립보드에 올린다 (메신저에 바로 붙여 넣기)
 * - haptic: 꾹 눌렀을 때의 짧은 진동
 * - readClipboard: 프롬프트 칸의 붙여넣기 버튼 (웹뷰는 클립보드 읽기 권한이 없음)
 * - startJob / updateJob / stopJob: 백그라운드 생성용 포그라운드 서비스와 진행·완료 알림. 생성 중인데 서비스 없이 뒤에
 *   있으면(시간 한도 등) jobHold 이벤트로 웹뷰의 새 요청을 멈추고, 앱을 열면 서비스를 다시 띄운 뒤 풀어 준다 (GenerationJob)
 * - notificationStatus / requestNotifications: 알림 권한 상태와 켜기 (설정 화면, 첫 백그라운드 생성 때 한 번)
 */
@CapacitorPlugin(
    name = "NaipNative",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") }
)
public class NaipNativePlugin extends Plugin {

    /** 받은 업데이트 APK (cache/updates) — 같은 내용(SHA-256)이 이미 있으면 다시 받지 않는다 */
    private static final String UPDATE_FILE = "NAIP-update.apk";
    /** 앱이 뒤에 있어 설치 화면을 못 띄웠을 때의 "업데이트 준비됨" 알림 */
    private static final int ID_UPDATE = 3;
    private static final String CHANNEL_UPDATE = "naip_update";
    /** 공유 사본(cache/share)은 이만큼 지나면 지운다 — 받는 앱이 다 읽을 시간은 넉넉히 */
    private static final long SHARE_KEEP_MS = 24L * 60 * 60 * 1000;

    /**
     * 갤러리 저장·클립보드 복사는 여기서 한 줄로 한다 — Capacitor 플러그인 스레드(모든 플러그인이 함께 씀)에서 base64를 풀고
     * 파일을 쓰면 그동안 다른 플러그인 호출(DB 조회·알림 갱신)이 밀린다. 한 줄이라 저장 순서(덮어쓰기·이름 겹침)는 그대로다.
     * 일이 없으면 스레드를 놓는다 — 액티비티가 다시 만들어질 때마다 옛 플러그인의 스레드가 남지 않게 (NativeHelpers.idlePool, 닫지 않는다)
     */
    private final ExecutorService io = NativeHelpers.idlePool(1, 30_000);

    /**
     * 생성 서비스를 띄우고 내리는 결정은 GenerationJob 이 한 잠금 안에서 한다 (플러그인 스레드의 startJob/stopJob 과
     * 메인 스레드의 onResume·서비스 콜백이 서로 앞지르지 않게). 이것은 그 결정을 이 앱의 Context·웹뷰로 옮긴다
     */
    private final GenerationJob.Host jobHost = new GenerationJob.Host() {
        @Override
        public boolean startService(String text) {
            Intent intent = new Intent(getContext(), GenerationService.class);
            intent.putExtra(GenerationService.EXTRA_TEXT, text);
            // Android 12+ 는 앱이 뒤에 있으면 ForegroundServiceStartNotAllowedException 을 던진다 — GenerationJob 이 받는다.
            // 시스템이 조용히 거절하면(null) 띄우지 못한 것으로 본다 (minSdk 29 라 Context 의 것을 바로 쓴다)
            return getContext().startForegroundService(intent) != null;
        }

        @Override
        public void hold(boolean held) {
            JSObject data = new JSObject();
            data.put("held", held);
            notifyListeners("jobHold", data);
        }

        @Override
        public void notice(String text) {
            if (!GenerationService.canNotify(getContext())) return;
            GenerationService.createChannels(getContext());
            getContext()
                .getSystemService(NotificationManager.class)
                .notify(GenerationService.ID_DONE, GenerationService.doneNotification(getContext(), text));
        }

        @Override
        public void clearProgress() {
            getContext().getSystemService(NotificationManager.class).cancel(GenerationService.ID_PROGRESS);
        }

        @Override
        public boolean requestStop() {
            notifyListeners("stopRequested", new JSObject());
            return true;
        }
    };

    @Override
    public void load() {
        GenerationJob.get().attach(jobHost);
        // 쌓인 캐시를 치운다 (하루 지난 공유 사본, 이미 설치한 업데이트 APK)
        new Thread(this::pruneCache).start();
    }

    /** 공유 사본은 하루 뒤에, 받은 업데이트 APK는 설치를 마쳤거나(이 앱과 같거나 낮은 빌드) 읽을 수 없으면 지운다 */
    private void pruneCache() {
        try {
            File cache = getContext().getCacheDir();
            long now = System.currentTimeMillis();
            NativeHelpers.pruneOlderThan(new File(cache, "share"), now, SHARE_KEEP_MS);
            File updates = new File(cache, "updates");
            // 받다 만 파일 — 한 시간 넘게 그대로면 끊긴 것
            File part = new File(updates, UPDATE_FILE + ".part");
            if (part.isFile() && now - part.lastModified() > 60L * 60 * 1000) part.delete();
            File apk = new File(updates, UPDATE_FILE);
            if (!apk.isFile()) return;
            PackageManager pm = getContext().getPackageManager();
            PackageInfo got = pm.getPackageArchiveInfo(apk.getPath(), 0);
            PackageInfo mine = pm.getPackageInfo(getContext().getPackageName(), 0);
            if (got == null || got.getLongVersionCode() <= mine.getLongVersionCode()) apk.delete();
        } catch (Exception ignored) {
            // 치우지 못해도 다음에 연 때 다시 한다 (설정 → 캐시 비우기로도 지운다)
        }
    }

    @Override
    protected void handleOnResume() {
        // 앱으로 돌아오면 완료·멈춤 알림은 더 필요 없다 (받은 업데이트는 화면 위 배너에서 설치한다)
        getContext().getSystemService(NotificationManager.class).cancel(GenerationService.ID_DONE);
        getContext().getSystemService(NotificationManager.class).cancel(ID_UPDATE);
        // 시간 한도 등으로 서비스 없이 멈춘 생성이 있으면 지금(앞에 있을 때) 서비스를 다시 띄우고 웹뷰에 "이어서"를 보낸다
        GenerationJob.get().onResume();
    }

    @Override
    protected void handleOnPause() {
        GenerationJob.get().onPause();
    }

    @Override
    protected void handleOnDestroy() {
        // 웹뷰가 없어진다 — 그 생성의 서비스를 내린다 (띄우는 중이면 startForeground 뒤에 스스로 내린다)
        GenerationJob.get().detach(jobHost);
    }

    @PluginMethod
    public void startJob(PluginCall call) {
        // 알림을 거부해도 서비스는 돈다 (알림만 안 보임). 권한은 여기서 묻지 않는다 — 설정 화면과 첫 생성 때 한 번 (requestNotifications)
        if (GenerationJob.get().start(call.getString("text", ""))) call.resolve();
        // 띄우지 못했다 — 앱을 연 동안은 생성이 이어지고, 뒤로 가면 멈췄다가 앱을 열 때 다시 띄운다 (GenerationJob)
        else call.reject("foreground service not started");
    }

    // ── 알림 권한 (src/lib/native.ts, components/NotifyRow.tsx) ───────────────

    /**
     * granted: 알림이 보인다 · prompt: 시스템 창으로 물어볼 수 있다 ·
     * denied: 두 번 거부했거나 앱 알림을 꺼 둠 — 앱 알림 설정 화면에서만 켤 수 있다
     */
    private String notificationState() {
        if (NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) return "granted";
        // Android 12 이하는 권한 없이 앱 알림 설정으로만 끈다. 13+ 도 권한은 있는데 알림을 꺼 둔 경우가 있다
        if (Build.VERSION.SDK_INT < 33) return "denied";
        PermissionState permission = getPermissionState("notifications");
        return permission == PermissionState.GRANTED || permission == PermissionState.DENIED ? "denied" : "prompt";
    }

    @PluginMethod
    public void notificationStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("state", notificationState());
        call.resolve(result);
    }

    /** 물어볼 수 있으면 시스템 창으로 묻는다. 물을 수 없고(denied) openSettings 면 이 앱의 알림 설정 화면을 연다 */
    @PluginMethod
    public void requestNotifications(PluginCall call) {
        String state = notificationState();
        if ("prompt".equals(state)) {
            requestPermissionForAlias("notifications", call, "notificationsAnswered");
            return;
        }
        if ("denied".equals(state) && Boolean.TRUE.equals(call.getBoolean("openSettings", false))) {
            Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(settings);
        }
        JSObject result = new JSObject();
        result.put("state", state);
        call.resolve(result);
    }

    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        JSObject result = new JSObject();
        result.put("state", notificationState());
        call.resolve(result);
    }

    @PluginMethod
    public void updateJob(PluginCall call) {
        // 서비스가 돌 때만 진행 알림을 쓰고 wake lock 을 다시 잡는다 (소식이 끊기면 저절로 풀린다)
        GenerationJob.get().update(call.getString("text", ""), call.getInt("done", 0), call.getInt("total", 0));
        call.resolve();
    }

    @PluginMethod
    public void stopJob(PluginCall call) {
        GenerationJob job = GenerationJob.get();
        job.stop();
        String text = call.getString("text");
        if (text != null && !job.isForeground() && GenerationService.canNotify(getContext())) {
            GenerationService.createChannels(getContext());
            getContext()
                .getSystemService(NotificationManager.class)
                .notify(GenerationService.ID_DONE, GenerationService.doneNotification(getContext(), text));
        }
        if (Boolean.TRUE.equals(call.getBoolean("vibrate", false))) {
            Vibrator vibrator = getContext().getSystemService(Vibrator.class);
            if (vibrator != null) vibrator.vibrate(VibrationEffect.createOneShot(250, VibrationEffect.DEFAULT_AMPLITUDE));
        }
        call.resolve();
    }

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        String base64 = call.getString("base64");
        String fileName = call.getString("fileName");
        String mimeType = call.getString("mimeType", "image/png");
        String folder = call.getString("folder");
        // ── Phase 5: path = "a/b" 여러 단계 하위 폴더 (단계마다 정리), overwrite = 이 앱이 만든 같은 파일을 새로 씀
        String path = call.getString("path");
        boolean overwrite = Boolean.TRUE.equals(call.getBoolean("overwrite", false));
        if (base64 == null || fileName == null) {
            call.reject("base64 and fileName are required");
            return;
        }
        String sub = path != null ? cleanPath(path) : (folder != null ? folder : "");
        String relative = Environment.DIRECTORY_PICTURES + "/NAIP" + (sub.isEmpty() ? "" : "/" + sub);
        io.execute(() -> {
            try {
                JSObject result = writeMedia(
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                    relative,
                    path != null ? cleanFileSegment(fileName) : fileName,
                    mimeType,
                    Base64.decode(base64, Base64.DEFAULT),
                    overwrite
                );
                call.resolve(result);
            } catch (OverwriteDenied e) {
                call.reject(e.getMessage(), "OVERWRITE_DENIED", e);
            } catch (Exception e) {
                // 코드는 JS(src/lib/native.ts nativeError)가 한국어 문구로 바꾼다
                call.reject("save failed: " + e.getMessage(), NativeHelpers.isNoSpace(e) ? "NO_SPACE" : "SAVE_FAILED", e);
            }
        });
    }

    // ── Phase 5: 내보내기 저장 도우미 ─────────────────────────────────────────

    /** 덮어쓰기를 바랐지만 같은 이름의 파일이 이 앱 것이 아니라(다른 앱·앱 재설치) 덮어쓸 수 없을 때 */
    static class OverwriteDenied extends Exception {
        OverwriteDenied(String msg) {
            super(msg);
        }
    }

    private static final java.util.regex.Pattern FORBIDDEN = java.util.regex.Pattern.compile("[\\\\/:*?\"<>|\\u0000-\\u001f]");
    private static final java.util.regex.Pattern EDGES = java.util.regex.Pattern.compile("^[.\\s]+|[.\\s]+$");
    private static final java.util.regex.Pattern EXTENSION = java.util.regex.Pattern.compile("\\.[A-Za-z0-9]{1,6}$");
    /**
     * 이름 한 단계의 한도 (UTF-8 바이트) — src/lib/native.ts EXPORT_NAME_BYTES와 같다. 앱이 계획한 이름(template.ts
     * sanitizeName, 200바이트)은 잘리지 않고, 255바이트 한도에서 확장자와 대기 중 파일의 ".pending-…-" 몫이 남는다
     */
    private static final int NAME_BYTES = 200;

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

    /** 폴더 이름 한 단계 정리 — src/lib/native.ts cleanExportSegment와 같은 규칙 (금지 문자 → _, 앞뒤 점·공백, 200바이트). 비면 "" */
    static String cleanSegment(String name) {
        if (name == null) return "";
        String s = EDGES.matcher(FORBIDDEN.matcher(name).replaceAll("_")).replaceAll("");
        return EDGES.matcher(utf8Prefix(s, NAME_BYTES)).replaceAll("");
    }

    /** 파일 이름 정리 — cleanSegment와 같되, 길면 확장자는 남기고 앞부분만 줄인다 (src/lib/native.ts cleanExportFileName) */
    static String cleanFileSegment(String name) {
        if (name == null) return "";
        String s = EDGES.matcher(FORBIDDEN.matcher(name).replaceAll("_")).replaceAll("");
        java.util.regex.Matcher ext = EXTENSION.matcher(s);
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

    /**
     * 이 앱이 만든 (relative 폴더, 이름) 항목 — 폴더·이름 모두 대소문자 무시 (공용 저장소는 대소문자를 가리지 않아
     * "P/minji/x.png"가 있으면 "P/Minji/x.png"는 같은 파일이다. listSaved·내보내기 계획과 같은 기준).
     * 없으면 null (권한 없이 보이는 것은 이 앱 것뿐)
     */
    private static Uri findOwn(ContentResolver resolver, Uri collection, String relative, String fileName) {
        String rel = relative.endsWith("/") ? relative : relative + "/";
        try (
            Cursor c = resolver.query(
                collection,
                new String[] { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.RELATIVE_PATH },
                // LIKE는 ASCII 대소문자를 가리지 않는다. _ · % 와일드카드로 더 걸린 것은 아래에서 다시 거른다
                MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                new String[] { rel },
                null
            )
        ) {
            if (c == null) return null;
            while (c.moveToNext()) {
                String r = c.getString(2);
                if (r == null) continue;
                if (!r.endsWith("/")) r = r + "/";
                if (rel.equalsIgnoreCase(r) && fileName.equalsIgnoreCase(c.getString(1))) {
                    return ContentUris.withAppendedId(collection, c.getLong(0));
                }
            }
        }
        return null;
    }

    private static String queryName(ContentResolver resolver, Uri uri) {
        try (Cursor c = resolver.query(uri, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) {
            // 이름을 못 읽으면 바란 이름으로 본다
        }
        return null;
    }

    private static JSObject savedResult(Uri uri, String rel, String root, String name, boolean overwritten, boolean renamed) {
        JSObject r = new JSObject();
        r.put("uri", uri.toString());
        r.put("name", name);
        r.put("path", rel.substring(root.length()) + name);
        r.put("overwritten", overwritten);
        r.put("renamed", renamed);
        return r;
    }

    /** 새 항목에 쓸 내용 — 바이트 배열이나 앱 전용 폴더의 파일 (NaipStoragePlugin.saveFileToGallery) */
    interface MediaSource {
        void writeTo(OutputStream out) throws Exception;
    }

    /**
     * 새 항목을 대기 상태로 만들어 내용을 다 쓰고 공개한다. 도중에 실패하면 만든 항목을 지우고 예외를 그대로 던진다
     * (반쯤 쓴·숨은 항목을 남기지 않는다 — 공개 실패도 성공으로 돌려주지 않는다)
     */
    private static Uri insertPublished(ContentResolver resolver, Uri collection, String relative, String fileName, String mimeType, MediaSource data)
        throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relative);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) throw new IllegalStateException("MediaStore insert failed");
        try {
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("cannot open output stream");
                data.writeTo(out);
            }
            ContentValues publish = new ContentValues();
            publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            // 공개되지 않으면 대기 상태로 남아 갤러리에 보이지 않는다 — 실패로 본다 (아래에서 지운다)
            if (resolver.update(uri, publish, null, null) < 1) throw new IllegalStateException("MediaStore publish failed");
        } catch (Exception e) {
            try {
                resolver.delete(uri, null, null);
            } catch (Exception ignored) {
                // 지우지 못한 대기 항목은 시스템이 기한이 지나면 지운다
            }
            throw e;
        }
        return uri;
    }

    /**
     * MediaStore에 쓴다. overwrite면 이 앱이 만든 같은 항목을 새 내용으로 바꾸고(교체한 새 버전), 없으면 새로 만든다.
     * 바꿀 때는 새 내용을 다른 항목에 끝까지 쓰고 공개한 뒤에야 옛 항목을 지우고 새 항목 이름을 옛 이름으로 바꾼다 —
     * 저장 공간이 모자라 쓰다 실패해도 지난번에 내보낸 파일은 그대로다 (예전에는 옛 파일을 먼저 비우고 숨겼다).
     * 새로 만들 때 같은 이름이 이미 있으면(이 앱 것이 아님) MediaStore가 "이름 (1)"로 바꾸는데 —
     * overwrite를 바랐으면 몰래 다른 이름으로 두지 않고 지운 뒤 OverwriteDenied, 아니면 바뀐 이름을 돌려준다(renamed).
     */
    private JSObject writeMedia(Uri collection, String relative, String fileName, String mimeType, byte[] data, boolean overwrite)
        throws Exception {
        return writeMedia(getContext().getContentResolver(), collection, relative, fileName, mimeType, (out) -> out.write(data), overwrite);
    }

    /** writeMedia와 같고 내용을 MediaSource에서 쓴다 (NaipStoragePlugin이 앱 전용 폴더의 파일을 그대로 복사할 때) */
    static JSObject writeMedia(
        ContentResolver resolver,
        Uri collection,
        String relative,
        String fileName,
        String mimeType,
        MediaSource data,
        boolean overwrite
    ) throws Exception {
        if (fileName.isEmpty()) throw new IllegalArgumentException("empty file name");
        String rel = relative.endsWith("/") ? relative : relative + "/";
        String pictures = Environment.DIRECTORY_PICTURES + "/NAIP/";
        String downloads = Environment.DIRECTORY_DOWNLOADS + "/NAIP/";
        String root = rel.startsWith(pictures) ? pictures : rel.startsWith(downloads) ? downloads : "";
        if (overwrite) {
            Uri existing = findOwn(resolver, collection, rel, fileName);
            if (existing != null) {
                // 1) 새 내용을 새 항목에 (실패하면 새 항목만 지워지고 옛 파일은 그대로)
                Uri fresh = insertPublished(resolver, collection, relative, fileName, mimeType, data);
                // 2) 새 내용이 안전하게 저장된 뒤에만 옛 파일을 지운다
                boolean oldGone;
                try {
                    oldGone = resolver.delete(existing, null, null) > 0;
                } catch (Exception e) {
                    oldGone = false;
                }
                // 3) 옛 파일과 이름이 겹쳐 "이름 (1)"이 됐으면 비운 이름으로 되돌린다
                String actual = queryName(resolver, fresh);
                if (oldGone && actual != null && !actual.equals(fileName)) {
                    try {
                        ContentValues rename = new ContentValues();
                        rename.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                        resolver.update(fresh, rename, null, null);
                    } catch (Exception ignored) {
                        // 이름을 못 바꾸면 바뀐 이름을 그대로 알린다 (renamed)
                    }
                    actual = queryName(resolver, fresh);
                }
                String name = actual != null ? actual : fileName;
                return savedResult(fresh, rel, root, name, true, !name.equals(fileName));
            }
        }
        Uri uri = insertPublished(resolver, collection, relative, fileName, mimeType, data);
        String actual = queryName(resolver, uri);
        boolean renamed = actual != null && !actual.equals(fileName);
        if (overwrite && renamed) {
            resolver.delete(uri, null, null);
            throw new OverwriteDenied("cannot overwrite " + fileName + ": the existing file belongs to another app or an earlier install");
        }
        return savedResult(uri, rel, root, actual != null ? actual : fileName, false, renamed);
    }

    /** ── Phase 5: 글 파일(내보내기 목록 CSV·JSON·TXT·MD)을 Download/NAIP[/path] 에 UTF-8로 저장 */
    @PluginMethod
    public void saveTextFile(PluginCall call) {
        String text = call.getString("text");
        String fileName = call.getString("fileName");
        String mimeType = call.getString("mimeType", "text/plain");
        String path = call.getString("path", "");
        boolean overwrite = Boolean.TRUE.equals(call.getBoolean("overwrite", false));
        if (text == null || fileName == null) {
            call.reject("text and fileName are required");
            return;
        }
        String sub = cleanPath(path);
        String relative = Environment.DIRECTORY_DOWNLOADS + "/NAIP" + (sub.isEmpty() ? "" : "/" + sub);
        try {
            call.resolve(
                writeMedia(
                    MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                    relative,
                    cleanSegment(fileName),
                    mimeType,
                    text.getBytes(StandardCharsets.UTF_8),
                    overwrite
                )
            );
        } catch (OverwriteDenied e) {
            call.reject(e.getMessage(), "OVERWRITE_DENIED", e);
        } catch (Exception e) {
            // 코드는 JS(src/lib/native.ts nativeError)가 한국어 문구로 바꾼다
            call.reject("save failed: " + e.getMessage(), NativeHelpers.isNoSpace(e) ? "NO_SPACE" : "SAVE_FAILED", e);
        }
    }

    /** ── Phase 5: 이 앱이 Pictures/NAIP[/path] 아래에 저장한 파일의 상대 경로 (권한 없이 보이는 것은 이 앱 것뿐) */
    @PluginMethod
    public void listSaved(PluginCall call) {
        String sub = cleanPath(call.getString("path", ""));
        String root = Environment.DIRECTORY_PICTURES + "/NAIP/";
        String prefix = root + (sub.isEmpty() ? "" : sub + "/");
        JSArray paths = new JSArray();
        try (
            Cursor c = getContext()
                .getContentResolver()
                .query(
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                    new String[] { MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.DISPLAY_NAME },
                    MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                    new String[] { root + "%" },
                    null
                )
        ) {
            while (c != null && c.moveToNext()) {
                String rel = c.getString(0);
                String name = c.getString(1);
                if (rel == null || name == null) continue;
                if (!rel.endsWith("/")) rel = rel + "/";
                // LIKE의 _ 는 한 글자 와일드카드라 앞부분을 다시 확인한다
                if (!rel.regionMatches(true, 0, prefix, 0, prefix.length())) continue;
                paths.put(rel.substring(root.length()) + name);
            }
            JSObject result = new JSObject();
            result.put("paths", paths);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("list failed: " + e.getMessage(), "LIST_FAILED", e);
        }
    }

    @PluginMethod
    public void copyImage(PluginCall call) {
        String base64 = call.getString("base64");
        String mimeType = call.getString("mimeType", "image/png");
        if (base64 == null) {
            call.reject("base64 is required");
            return;
        }
        io.execute(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "clipboard");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("cannot create cache dir");
                // 이전에 복사한 파일은 지운다 (붙여 넣는 앱이 읽는 중일 수 있어 가장 최근 것은 남긴다)
                File[] old = dir.listFiles();
                if (old != null && old.length > 1) {
                    java.util.Arrays.sort(old, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                    for (int i = 1; i < old.length; i++) old[i].delete();
                }
                String ext = "image/webp".equals(mimeType) ? ".webp" : ".png";
                File file = new File(dir, "NAIP_" + System.currentTimeMillis() + ext);
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(Base64.decode(base64, Base64.DEFAULT));
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                ClipData clip = ClipData.newUri(getContext().getContentResolver(), "NAIP image", uri);
                ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
                if (clipboard == null) throw new IllegalStateException("clipboard unavailable");
                // 시스템이 붙여 넣는 앱에 이 주소를 읽을 권한을 넘겨준다 (FileProvider grantUriPermissions)
                clipboard.setPrimaryClip(clip);
                call.resolve();
            } catch (Exception e) {
                call.reject("copy failed: " + e.getMessage(), NativeHelpers.isNoSpace(e) ? "NO_SPACE" : "COPY_FAILED", e);
            }
        });
    }

    @PluginMethod
    public void copyText(PluginCall call) {
        ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
        if (clipboard == null) {
            call.reject("clipboard unavailable", "CLIPBOARD");
            return;
        }
        clipboard.setPrimaryClip(ClipData.newPlainText(call.getString("label", "NAIP"), call.getString("text", "")));
        call.resolve();
    }

    @PluginMethod
    public void haptic(PluginCall call) {
        getActivity()
            .runOnUiThread(() -> {
                getBridge().getWebView().performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                call.resolve();
            });
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
        ClipData clip = clipboard != null ? clipboard.getPrimaryClip() : null;
        CharSequence text = clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).coerceToText(getContext()) : null;
        JSObject result = new JSObject();
        result.put("text", text != null ? text.toString() : "");
        call.resolve(result);
    }

    /** 웹뷰가 화면에 없으면 JS 타이머가 크게 늦어지므로, 장 사이 대기는 여기서 센다 */
    @PluginMethod
    public void delay(PluginCall call) {
        int ms = Math.max(0, call.getInt("ms", 0));
        new Handler(Looper.getMainLooper()).postDelayed(() -> call.resolve(), ms);
    }

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity()
            .runOnUiThread(() -> {
                if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                call.resolve();
            });
    }

    private static HttpURLConnection open(String url, String accept, String token) throws Exception {
        if (!url.startsWith("https://")) throw new IllegalArgumentException("https only");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Accept", accept);
        c.setRequestProperty("User-Agent", "NAIP-updater");
        if (token != null && !token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);
        return c;
    }

    /** 업데이트 확인용 GET (웹뷰의 CORS·권한과 무관하게 동작하도록 네이티브로 요청) */
    @PluginMethod
    public void httpGet(PluginCall call) {
        String url = call.getString("url", "");
        String token = call.getString("token");
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = open(url, "application/vnd.github+json", token);
                int status = c.getResponseCode();
                // 저장소 이름이 바뀌었거나 옮겨졌다 (GitHub API 는 301 로 새 주소를 알린다) — GitHub API 안에서만 몇 번 따라간다
                for (int hop = 0; hop < 3 && NativeHelpers.isRedirect(status); hop++) {
                    String location = c.getHeaderField("Location");
                    String next = location != null ? new URL(c.getURL(), location).toString() : null;
                    if (!NativeHelpers.isGithubApi(next)) break;
                    c.disconnect();
                    c = open(next, "application/vnd.github+json", token);
                    status = c.getResponseCode();
                }
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] chunk = new byte[8192];
                    for (int n; (n = in.read(chunk)) > 0;) buf.write(chunk, 0, n);
                }
                JSObject result = new JSObject();
                result.put("status", status);
                result.put("body", new String(buf.toByteArray(), StandardCharsets.UTF_8));
                call.resolve(result);
            } catch (java.net.SocketTimeoutException e) {
                call.reject("request timed out", "TIMEOUT", e);
            } catch (Exception e) {
                call.reject("request failed: " + e.getMessage(), "NETWORK", e);
            } finally {
                if (c != null) c.disconnect();
            }
        })
            .start();
    }

    /** 응답 본문은 이만큼만 읽는다 (목록 XML 한 쪽은 수백 KB) */
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

    /** 외부 저장소 요청 — method·url·headers·bodyBase64(선택)를 받아 status·headers(소문자)·body(글자)를 돌려준다 */
    @PluginMethod
    public void httpRequest(PluginCall call) {
        String method = call.getString("method", "GET");
        String url = call.getString("url", "");
        JSObject headers = call.getObject("headers", new JSObject());
        String bodyBase64 = call.getString("bodyBase64");
        int timeout = call.getInt("timeoutMs", 60000);
        // 휴대폰은 http(평문) 연결을 막는다 (targetSdk 28+) — 원인과 다른 "네트워크 끊김"이 되지 않게 먼저 거절한다
        if (!url.startsWith("https://")) {
            call.reject("https only", "InvalidUrl");
            return;
        }
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestMethod(method);
                c.setInstanceFollowRedirects(false);
                c.setUseCaches(false);
                c.setConnectTimeout(Math.min(timeout, 20000));
                c.setReadTimeout(timeout);
                // 압축하지 않은 응답 — Content-Length가 실제 파일 크기여야 공개 주소 검사가 맞는다 (서명하지 않는 헤더)
                c.setRequestProperty("Accept-Encoding", "identity");
                Iterator<String> names = headers.keys();
                while (names.hasNext()) {
                    String name = names.next();
                    c.setRequestProperty(name, headers.getString(name));
                }
                byte[] body = bodyBase64 != null ? Base64.decode(bodyBase64, Base64.DEFAULT) : null;
                if (body != null || "PUT".equals(method) || "POST".equals(method)) {
                    byte[] data = body != null ? body : new byte[0];
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(data.length);
                    try (OutputStream out = c.getOutputStream()) {
                        out.write(data);
                    }
                }
                int status = c.getResponseCode();
                JSObject outHeaders = new JSObject();
                for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                    if (e.getKey() == null || e.getValue() == null) continue;
                    outHeaders.put(e.getKey().toLowerCase(Locale.ROOT), String.join(",", e.getValue()));
                }
                String text = "";
                if (!"HEAD".equals(method)) {
                    InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                    if (in != null) {
                        try (InputStream src = in) {
                            ByteArrayOutputStream buf = new ByteArrayOutputStream();
                            byte[] chunk = new byte[8192];
                            for (int n; (n = src.read(chunk)) > 0;) {
                                if (buf.size() + n > MAX_RESPONSE_BYTES) break;
                                buf.write(chunk, 0, n);
                            }
                            text = new String(buf.toByteArray(), StandardCharsets.UTF_8);
                        }
                    }
                }
                JSObject result = new JSObject();
                result.put("status", status);
                result.put("headers", outHeaders);
                result.put("body", text);
                call.resolve(result);
            } catch (java.net.SocketTimeoutException e) {
                call.reject("request timed out", "Timeout");
            } catch (java.net.UnknownHostException e) {
                call.reject("unknown host", "UnknownHostException");
            } catch (Exception e) {
                // 메시지에 주소·헤더를 넣지 않는다 — 예외 종류만
                call.reject("request failed: " + e.getClass().getSimpleName(), "NETWORK");
            } finally {
                if (c != null) c.disconnect();
            }
        })
            .start();
    }

    /** 업데이트 실패 — code 는 JS(src/stores/update.ts updateErrorText)가 한국어 문구로 바꾼다 */
    static final class UpdateFailure extends Exception {
        final String code;

        UpdateFailure(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    /**
     * 새 APK를 캐시에 내려받아(진행률은 updateProgress 이벤트) 시스템 설치 화면을 띄운다.
     * 받은 크기가 Content-Length 와 같고, sha256(릴리스 자산의 digest)을 주면 그와 같아야 설치한다 — 다르면 지우고 거절한다.
     * 같은 내용을 이미 받아 두었으면 다시 받지 않는다. 앱이 뒤에 있으면 설치 화면을 띄울 수 없어(Android 10+ 뒤에서 화면
     * 띄우기 제한) "업데이트 준비됨" 알림을 남기고 launched=false 로 끝낸다 — 앱으로 돌아와 배너에서 설치한다
     */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        String url = call.getString("url", "");
        String token = call.getString("token");
        String sha256 = NativeHelpers.expectedSha256(call.getString("sha256"));
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new UpdateFailure("CACHE_DIR", "cannot create cache dir");
                File apk = new File(dir, UPDATE_FILE);

                // 같은 릴리스 파일을 이미 받아 확인해 두었다 (설치를 취소했거나 받는 사이 앱을 벗어났을 때)
                boolean cached = sha256 != null && apk.isFile() && sha256.equals(NativeHelpers.sha256Of(apk));
                if (!cached) download(url, token, sha256, dir, apk);

                // 받은 파일이 정말 이 앱의 APK인지 확인하고 나서 설치 화면으로 넘긴다
                PackageInfo info = getContext().getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null || !getContext().getPackageName().equals(info.packageName)) {
                    apk.delete();
                    throw new UpdateFailure("NOT_NAIP", "downloaded file is not a NAIP package");
                }

                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                JSObject result = new JSObject();
                if (GenerationJob.get().isForeground()) {
                    getActivity().startActivity(install);
                    result.put("launched", true);
                } else {
                    notifyUpdateReady(install);
                    result.put("launched", false);
                }
                call.resolve(result);
            } catch (UpdateFailure e) {
                call.reject(e.getMessage(), e.code, e);
            } catch (java.net.SocketTimeoutException e) {
                call.reject("timeout", "TIMEOUT", e);
            } catch (java.io.IOException e) {
                call.reject(String.valueOf(e.getMessage()), NativeHelpers.isNoSpace(e) ? "NO_SPACE" : "NETWORK", e);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()), "UPDATE_FAILED", e);
            }
        })
            .start();
    }

    /** url 에서 받아 apk 로 둔다 — 다 받고 크기·SHA-256 을 확인한 뒤에만 옛 파일을 바꾼다 */
    private void download(String url, String token, String sha256, File dir, File apk) throws Exception {
        HttpURLConnection c = null;
        File part = new File(dir, UPDATE_FILE + ".part");
        try {
            String current = url;
            int status = 0;
            for (int hop = 0; hop < 6; hop++) {
                // 토큰은 처음 요청(GitHub)에만 — 리다이렉트된 저장소 주소로는 보내지 않는다
                c = open(current, "application/octet-stream", hop == 0 ? token : null);
                status = c.getResponseCode();
                if (status < 300 || status >= 400) break;
                current = c.getHeaderField("Location");
                c.disconnect();
                c = null;
                if (current == null) throw new UpdateFailure("DOWNLOAD_HTTP", "redirect without location (" + status + ")");
            }
            if (c == null || status != 200) throw new UpdateFailure("DOWNLOAD_HTTP", "download failed (" + status + ")");

            long total = c.getContentLengthLong();
            long received = 0;
            long lastNotified = 0;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] chunk = new byte[65536];
                for (int n; (n = in.read(chunk)) > 0;) {
                    out.write(chunk, 0, n);
                    md.update(chunk, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - lastNotified > 150) {
                        lastNotified = now;
                        JSObject progress = new JSObject();
                        progress.put("received", received);
                        progress.put("total", total);
                        notifyListeners("updateProgress", progress);
                    }
                }
            }
            if (total >= 0 && received != total) {
                part.delete();
                throw new UpdateFailure("INCOMPLETE", "received " + received + " of " + total + " bytes");
            }
            if (sha256 != null && !sha256.equals(NativeHelpers.hex(md.digest()))) {
                part.delete();
                throw new UpdateFailure("DIGEST_MISMATCH", "SHA-256 does not match the release asset");
            }
            if (apk.exists() && !apk.delete()) throw new UpdateFailure("CACHE_DIR", "cannot replace the old download");
            if (!part.renameTo(apk)) throw new UpdateFailure("CACHE_DIR", "cannot move the download");
        } catch (Exception e) {
            part.delete();
            throw e;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** 앱이 뒤에 있을 때 받기가 끝났다 — 누르면 설치 화면이 뜨는 알림 (알림을 꺼 두었으면 앱으로 돌아와 배너에서 설치) */
    private void notifyUpdateReady(Intent install) {
        if (!GenerationService.canNotify(getContext())) return;
        NotificationManager nm = getContext().getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL_UPDATE, "업데이트", NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(
            getContext(),
            ID_UPDATE,
            install,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        nm.notify(
            ID_UPDATE,
            new NotificationCompat.Builder(getContext(), CHANNEL_UPDATE)
                .setSmallIcon(R.drawable.ic_stat_naip)
                .setContentTitle("NAIP 업데이트 준비됨")
                .setContentText("눌러서 설치합니다")
                .setAutoCancel(true)
                .setContentIntent(open)
                .build()
        );
    }
}
