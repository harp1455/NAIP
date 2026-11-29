package io.github.harp1455.naip;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * 대량 생성 중 앱이 뒤로 가도 프로세스와 네트워크가 살아 있도록 하는 포그라운드 서비스.
 * 실제 생성은 웹뷰의 JS가 하고, 이 서비스는 진행 알림과 wake lock만 쥔다.
 * 언제 띄우고 내릴지(웹뷰의 시작·끝, 알림의 중지, 시간 한도, 앱을 열 때 다시 띄우기)는 GenerationJob 이 한 잠금 안에서 정한다 —
 * 이 클래스는 그 결정을 Android 호출로 옮길 뿐이다.
 *
 * Android 15+ 는 dataSync 포그라운드 서비스를 앱을 열지 않은 채 하루 6시간까지만 허락한다 (앱을 앞으로 가져오면 다시 센다).
 * 한도가 차면 시스템이 onTimeout 을 부르고, 몇 초 안에 멈추지 않으면 앱을 강제 종료한다 — 그래서 바로 멈추고, 웹뷰에는
 * "멈춤"을 보내 새 요청을 보내지 않게 한다 (대기열은 지우지 않는다). 한도를 피하려고 뒤에서 다시 띄우거나 종류를 바꾸지 않는다.
 * 사용자가 앱을 열면 GenerationJob.onResume 이 서비스를 다시 띄우고 웹뷰가 이어서 한다. 그 사이 앱이 닫혔으면 대기열 저장
 * (queue-persist)에 남은 배치를 다음에 열 때 이어서 할지 묻는다.
 */
public class GenerationService extends Service implements GenerationJob.Svc {

    static final String CHANNEL_PROGRESS = "naip_progress";
    static final String CHANNEL_DONE = "naip_done";
    static final int ID_PROGRESS = 1;
    static final int ID_DONE = 2;
    static final String EXTRA_TEXT = "text";
    /** 진행 알림의 "중지" 단추가 보내는 동작 */
    static final String ACTION_STOP = "io.github.harp1455.naip.STOP_GENERATION";
    /** 시간 한도로 멈췄을 때 남기는 알림 */
    static final String TIMEOUT_TEXT = GenerationJob.TIMEOUT_TEXT;
    /**
     * wake lock 을 쥐는 시간. 진행 알림(updateJob)마다 다시 잡으므로 생성이 이어지는 동안은 유지되고,
     * 웹뷰가 멈춰 소식이 끊기면 이만큼 뒤에 저절로 풀린다 (한 장이 오래 걸려도 넉넉하게)
     */
    private static final long WAKE_LOCK_WINDOW_MS = 30L * 60 * 1000;

    private PowerManager.WakeLock wakeLock;

    static void createChannels(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel progress = new NotificationChannel(CHANNEL_PROGRESS, "생성 진행", NotificationManager.IMPORTANCE_LOW);
        progress.setShowBadge(false);
        nm.createNotificationChannel(progress);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL_DONE, "생성 완료", NotificationManager.IMPORTANCE_DEFAULT));
    }

    /** 알림을 띄울 수 있다 (Android 13+ 는 권한이 있어야). 없어도 서비스는 돈다 — 알림만 안 보인다 */
    static boolean canNotify(Context context) {
        return (
            Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        );
    }

    private static PendingIntent openApp(Context context) {
        Intent intent = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static PendingIntent stopIntent(Context context) {
        Intent intent = new Intent(context, GenerationService.class).setAction(ACTION_STOP);
        return PendingIntent.getService(context, 1, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static Notification progressNotification(Context context, String text, int done, int total) {
        return new NotificationCompat.Builder(context, CHANNEL_PROGRESS)
            .addAction(0, "중지", stopIntent(context))
            .setSmallIcon(R.drawable.ic_stat_naip)
            .setContentTitle("NAIP 생성 중")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(total, done, total <= 0)
            .setContentIntent(openApp(context))
            .build();
    }

    static Notification doneNotification(Context context, String text) {
        return new NotificationCompat.Builder(context, CHANNEL_DONE)
            .setSmallIcon(R.drawable.ic_stat_naip)
            .setContentTitle("NAIP")
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setContentIntent(openApp(context))
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannels(this);
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            // 알림의 "중지": 웹뷰에 알려 지금 배치와 대기열을 멈추게 한다. 서비스는 웹뷰가 stopJob 으로 끝낸다
            GenerationJob.get().onStopAction(this, startId);
        } else {
            // startForegroundService 로 띄웠다 — GenerationJob.onStart 가 무엇보다 먼저 startForeground 를 부른다
            GenerationJob.get().onStart(this, startId);
        }
        return START_NOT_STICKY;
    }

    /** Android 15+ (API 35): dataSync 서비스가 시간 한도에 닿았다. 바로 멈춘다 — 늦으면 시스템이 앱을 강제 종료한다 */
    @Override
    public void onTimeout(int startId, int fgsType) {
        GenerationJob.get().onTimeout(this, startId);
    }

    @Override
    public void onDestroy() {
        GenerationJob.get().onDestroy(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ── GenerationJob.Svc ───────────────────────────────────────────────

    @Override
    public void goForeground(String text) {
        startForeground(ID_PROGRESS, progressNotification(this, text, 0, 0), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
    }

    @Override
    public void finish(int startId) {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf(startId);
    }

    @Override
    public void end(int startId) {
        stopSelf(startId);
    }

    @Override
    public synchronized void holdWakeLock() {
        if (wakeLock == null) {
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "naip:generation");
            wakeLock.setReferenceCounted(false);
        }
        // 참조를 세지 않는 wake lock 은 다시 잡으면 풀릴 시각이 새로 정해진다
        wakeLock.acquire(WAKE_LOCK_WINDOW_MS);
    }

    @Override
    public synchronized void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }

    @Override
    public void progress(String text, int done, int total) {
        if (!canNotify(this)) return;
        getSystemService(NotificationManager.class).notify(ID_PROGRESS, progressNotification(this, text, done, total));
    }
}
