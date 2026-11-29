package io.github.harp1455.naip;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

/**
 * 대량 생성 중 앱이 뒤로 가도 프로세스와 네트워크가 살아 있도록 하는 포그라운드 서비스.
 * 실제 생성은 웹뷰의 JS가 하고, 이 서비스는 진행 알림과 wake lock만 쥔다.
 *
 * Android 15+ 는 dataSync 포그라운드 서비스를 하루 6시간(사용자가 앱을 앞으로 가져오면 다시 셈)까지만 허락한다.
 * 한도가 차면 시스템이 onTimeout 을 부르고, 몇 초 안에 멈추지 않으면 앱을 강제 종료한다 — 그래서 바로 멈추고 알린다.
 * 한도를 피하려고 뒤에서 다시 띄우거나 종류를 바꾸지 않는다. 남은 대기열은 웹뷰의 대기열 저장(queue-persist)에 남아
 * 앱이 닫혔으면 다음에 열 때 이어서 할지 묻고, 앱이 살아 있었으면 앱을 열면 이어서 돈다 — 그때(사용자가 앱을 앞으로
 * 가져와 시스템이 한도를 다시 채운 뒤) 생성이 아직 끝나지 않았으면 플러그인이 이 서비스를 다시 띄운다 (NaipNativePlugin.handleOnResume).
 */
public class GenerationService extends Service {

    static final String CHANNEL_PROGRESS = "naip_progress";
    static final String CHANNEL_DONE = "naip_done";
    static final int ID_PROGRESS = 1;
    static final int ID_DONE = 2;
    static final String EXTRA_TEXT = "text";
    /** 진행 알림의 "중지" 단추가 보내는 동작 */
    static final String ACTION_STOP = "io.github.harp1455.naip.STOP_GENERATION";
    /** 시간 한도로 멈췄을 때 남기는 알림 */
    static final String TIMEOUT_TEXT = "백그라운드 시간 한도로 멈췄습니다 — 앱을 열면 이어서 할 수 있어요";
    /**
     * wake lock 을 쥐는 시간. 진행 알림(updateJob)마다 다시 잡으므로 생성이 이어지는 동안은 유지되고,
     * 웹뷰가 멈춰 소식이 끊기면 이만큼 뒤에 저절로 풀린다 (한 장이 오래 걸려도 넉넉하게)
     */
    private static final long WAKE_LOCK_WINDOW_MS = 30L * 60 * 1000;

    /** 지금 돌고 있는 서비스 — 진행 알림 때 wake lock 을 다시 잡으려고 */
    private static volatile GenerationService running;

    private PowerManager.WakeLock wakeLock;
    /** 시간 한도로 멈추는 중 — wake lock 을 다시 잡지 않는다 */
    private boolean stopping = false;

    static void createChannels(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel progress = new NotificationChannel(CHANNEL_PROGRESS, "생성 진행", NotificationManager.IMPORTANCE_LOW);
        progress.setShowBadge(false);
        nm.createNotificationChannel(progress);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL_DONE, "생성 완료", NotificationManager.IMPORTANCE_DEFAULT));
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

    /** 진행 알림(updateJob)마다 — 돌고 있는 서비스의 wake lock 시간을 다시 잰다 */
    static void refreshWakeLock() {
        GenerationService s = running;
        if (s != null) s.holdWakeLock();
    }

    private synchronized void holdWakeLock() {
        if (stopping) return;
        if (wakeLock == null) {
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "naip:generation");
            wakeLock.setReferenceCounted(false);
        }
        // 참조를 세지 않는 wake lock 은 다시 잡으면 풀릴 시각이 새로 정해진다
        wakeLock.acquire(WAKE_LOCK_WINDOW_MS);
    }

    private synchronized void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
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
            boolean delivered = NaipNativePlugin.requestStop();
            if (!delivered) stopSelf();
            else {
                getSystemService(NotificationManager.class)
                    .notify(ID_PROGRESS, progressNotification(this, "중지하는 중…", 0, 0));
            }
            return START_NOT_STICKY;
        }
        String text = intent != null ? intent.getStringExtra(EXTRA_TEXT) : null;
        Notification n = progressNotification(this, text != null ? text : "", 0, 0);
        startForeground(ID_PROGRESS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        synchronized (this) {
            stopping = false;
        }
        running = this;
        holdWakeLock();
        return START_NOT_STICKY;
    }

    /**
     * Android 15+ (API 35): dataSync 서비스가 시간 한도에 닿았다. 바로 멈춘다 — 늦으면 시스템이 앱을 강제 종료한다.
     * 웹뷰에 "중지"를 보내지 않는다: 그 길(알림의 중지와 같다)은 저장된 대기열까지 지운다. 대기열은 그대로 두고,
     * 서비스가 없어진 앱은 시스템이 멈추거나 닫는다. 진행 알림은 걷고 "앱을 열면 이어서" 알림을 남긴다.
     */
    @Override
    public void onTimeout(int startId, int fgsType) {
        synchronized (this) {
            stopping = true;
        }
        if (running == this) running = null;
        // 이 뒤의 진행 소식(updateJob)이 진행 알림을 다시 띄우지 않게
        NaipNativePlugin.jobTimedOut();
        releaseWakeLock();
        try {
            createChannels(this);
            getSystemService(NotificationManager.class).notify(ID_DONE, doneNotification(this, TIMEOUT_TEXT));
        } catch (RuntimeException e) {
            // 알림을 못 남겨도 멈추는 것은 해야 한다
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        releaseWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
