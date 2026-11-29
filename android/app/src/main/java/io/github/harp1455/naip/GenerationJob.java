package io.github.harp1455.naip;

/**
 * 백그라운드 생성 서비스(GenerationService)를 언제 띄우고 내릴지 한곳에서 정한다. Android API 를 쓰지 않아
 * 데스크톱 JVM 에서 순서를 시험한다 (tests/java/GenerationJobCheck.java, tests/generation-job.test.ts).
 * 실제 일(서비스 띄우기, 포그라운드로 올리기·내리기, 알림, 웹뷰 이벤트)은 Host(플러그인)와 Svc(서비스)가 한다.
 *
 * 부르는 스레드가 섞인다 — start/update/stop 은 Capacitor 플러그인 스레드, onStart/onStopAction/onTimeout/onDestroy/
 * onResume/onPause 는 메인 스레드. 그래서 모든 판단과 그에 따른 호출을 한 잠금(이 객체) 안에서 한다.
 *
 * 지키는 것:
 * 1. startForegroundService 로 띄운 서비스는 onStartCommand 에서 무엇보다 먼저 startForeground 를 부른다. 그 전에
 *    내리면(Context.stopService·stopSelf) 시스템이 앱을 강제 종료한다. 그래서 웹뷰가 생성을 끝내도(stop) 띄우는 중이면
 *    밖에서 내리지 않고, onStart 가 startForeground 를 부른 뒤 스스로 내린다.
 * 2. 끝난 생성(stop)의 서비스를 다시 띄우지 않는다 — 앱을 열 때 다시 띄우기(onResume)도 같은 잠금 안에서 아직 끝나지
 *    않았는지 보고 띄운다. 서비스를 내릴 때는 마지막으로 받은 startId 로만 내린다 (그 뒤에 온 시작을 지우지 않게).
 * 3. 뒤에서는 서비스를 다시 띄우지 않는다. Android 15+ 의 시간 한도(onTimeout)를 피하려 하지 않는다 —
 *    다시 띄우는 것은 사용자가 앱을 앞으로 가져왔을 때(onResume)뿐이다.
 * 4. 생성 중인데 서비스 없이 뒤에 있으면(시간 한도·띄우기 실패) 웹뷰에 "멈춤"(hold)을 보내 새 요청을 보내지 않게 하고
 *    알림으로 알린다. 대기열은 웹뷰의 대기열 저장(queue-persist)에 그대로 있어, 앱을 열면(onResume) "이어서"를 보내고,
 *    그 사이 앱이 닫혔으면 다음에 열 때 이어서 할지 묻는다.
 */
final class GenerationJob {

    /*
     * 멈춤 알림은 "이어서 할 수 있다"까지만 말한다 — 앱을 열 때 프로세스가 살아 있으면 그 자리에서 이어서 하지만,
     * 그사이 시스템이 앱을 닫았으면 다음에 열 때 이어서 할지 묻는다 (받는 중이던 장이 있었으면 그 장은 "확인 필요")
     */
    /** 시간 한도로 멈췄을 때 남기는 알림 */
    static final String TIMEOUT_TEXT = "Android 백그라운드 시간 한도로 생성을 멈췄습니다 — 남은 장은 앱을 열면 이어서 할 수 있습니다";
    /** 서비스를 띄우지 못했거나 시스템이 내려, 뒤에서 이어 가지 못할 때 남기는 알림 */
    static final String NO_SERVICE_TEXT = "백그라운드에서 이어 가지 못해 생성을 멈췄습니다 — 남은 장은 앱을 열면 이어서 할 수 있습니다";
    /** 알림의 "중지"를 웹뷰에 전한 뒤 진행 알림에 보이는 글 */
    static final String STOPPING_TEXT = "중지하는 중…";

    /** 앱(플러그인) 쪽 일 */
    interface Host {
        /** Context.startForegroundService — 시스템이 막으면 던진다. 띄우지 못했으면 false */
        boolean startService(String text);

        /** 웹뷰에 알린다: true = 새 요청을 보내지 말고 기다릴 것 (대기열은 그대로), false = 이어서 */
        void hold(boolean held);

        /** 멈춘 까닭을 완료 알림 자리에 남긴다 */
        void notice(String text);

        /** 진행 알림을 지운다 (서비스 없이 남지 않게) */
        void clearProgress();

        /** 알림의 "중지"를 웹뷰에 전한다. 받을 곳이 없으면 false */
        boolean requestStop();
    }

    /** 서비스 쪽 일 (GenerationService 하나) */
    interface Svc {
        /** startForeground(진행 알림, dataSync) — 시스템이 막으면 던진다 */
        void goForeground(String text);

        /** stopForeground(REMOVE) 다음 stopSelf(startId) */
        void finish(int startId);

        /** stopSelf(startId) — 그 뒤에 온 시작이 있으면 시스템이 내리지 않는다 */
        void end(int startId);

        void holdWakeLock();

        void releaseWakeLock();

        /** 진행 알림을 새로 쓴다 */
        void progress(String text, int done, int total);
    }

    private static final GenerationJob INSTANCE = new GenerationJob();

    static GenerationJob get() {
        return INSTANCE;
    }

    private Host host;
    /** 웹뷰의 생성이 서비스를 바란다 (start ~ stop) */
    private boolean wanted = false;
    /** startForegroundService 를 불렀고 그 onStartCommand 가 아직 오지 않았다 */
    private boolean starting = false;
    /** startForeground 까지 마치고 돌고 있는 서비스 */
    private Svc running;
    /** 마지막으로 onStartCommand(시작·중지)를 받은 서비스와 그 startId */
    private Svc lastSvc;
    private int lastStartId = -1;
    /** 앱 화면이 앞에 있다 (onResume ~ onPause) */
    private boolean foreground = true;
    /** 웹뷰에 "멈춤"을 보냈다 */
    private boolean held = false;
    /** 서비스 없이 뒤에 가면 남길 알림 — 시간 한도로 내린 뒤 서비스가 다시 돌기 전까지는 시간 한도 알림 */
    private String lostText = NO_SERVICE_TEXT;
    /** 마지막 진행 글 — 서비스를 (다시) 띄울 때 알림에 쓴다 */
    private String text = "";

    GenerationJob() {}

    /**
     * 플러그인이 새로 올라왔다 (새 웹뷰). 그 전 웹뷰의 생성은 이미 없다 — 남은 서비스가 있으면 내리고,
     * 그 생성 때문에 앱을 열 때 서비스를 다시 띄우지 않게 한다
     */
    synchronized void attach(Host h) {
        // 그 전 웹뷰에는 더 알리지 않는다
        host = null;
        if (wanted || running != null) stopLocked();
        held = false;
        host = h;
    }

    /**
     * 플러그인이 내려간다 (액티비티가 없어짐) — 그 웹뷰의 생성도 없다. 서비스를 내린다 (띄우는 중이면 onStart 가
     * startForeground 를 부른 뒤 스스로 내린다). 이미 새 플러그인이 붙었으면 그쪽 생성은 건드리지 않는다
     */
    synchronized void detach(Host h) {
        if (host != h) return;
        host = null;
        stopLocked();
    }

    // ── 웹뷰(플러그인 스레드) ─────────────────────────────────────────────

    /** 생성을 시작했다 (startJob). 서비스가 돌거나 뜨는 중이면 true, 띄우지 못했으면 false */
    synchronized boolean start(String text) {
        this.text = text != null ? text : "";
        wanted = true;
        lostText = NO_SERVICE_TEXT;
        // 새 생성 — 지난 멈춤은 끝났다
        releaseLocked();
        boolean ok = ensureServiceLocked();
        if (!ok) holdIfBackgroundLocked();
        return ok;
    }

    /** 진행 소식 (updateJob) — 서비스가 돌 때만 진행 알림을 쓰고 wake lock 시간을 다시 잰다 */
    synchronized void update(String text, int done, int total) {
        this.text = text != null ? text : "";
        if (running == null) return;
        running.holdWakeLock();
        running.progress(this.text, done, total);
    }

    /** 생성이 끝났다 (stopJob) — 이 생성의 서비스는 다시 띄우지 않는다 */
    synchronized void stop() {
        stopLocked();
    }

    // ── 서비스(메인 스레드) ──────────────────────────────────────────────

    /** onStartCommand(시작) — startForegroundService 로 띄웠으니 무엇이든 먼저 startForeground 를 부른다 */
    synchronized void onStart(Svc s, int startId) {
        starting = false;
        noteLocked(s, startId);
        try {
            s.goForeground(text);
        } catch (RuntimeException e) {
            // Android 12+ 의 뒤에서 시작 막힘, 15+ 의 시간 한도가 이미 참 — 앱을 죽이지 않고 서비스만 내린다
            // (시스템은 startForeground 를 막기 전에 "startForeground 를 기다림" 표시를 이미 지웠다)
            if (running == s) running = null;
            s.releaseWakeLock();
            s.end(startId);
            if (host != null) host.clearProgress();
            if (wanted) holdIfBackgroundLocked();
            return;
        }
        if (!wanted) {
            // 띄우는 사이에 생성이 끝났다 — startForeground 는 불렀으니 이제 내린다
            if (running == s) running = null;
            s.releaseWakeLock();
            s.finish(startId);
            return;
        }
        running = s;
        lostText = NO_SERVICE_TEXT;
        s.holdWakeLock();
    }

    /** onStartCommand(알림의 "중지") — 웹뷰에 전했으면 서비스는 웹뷰가 stop 으로 끝낸다 */
    synchronized void onStopAction(Svc s, int startId) {
        noteLocked(s, startId);
        boolean delivered = wanted && host != null && host.requestStop();
        if (delivered && running == s) {
            s.progress(STOPPING_TEXT, 0, 0);
            return;
        }
        // 전할 생성이 없다 (끝났거나 웹뷰가 없다) — 생성을 끝낸 것으로 보고 이 서비스를 내린다.
        // 전했어도 이 서비스가 도는 것이 아니면(시간 한도로 내린 뒤 남은 것) 내린다 — 뒤에 온 시작이 있으면 시스템이 남긴다
        if (!delivered && wanted) stopLocked();
        if (running == s) {
            running = null;
            s.releaseWakeLock();
            s.finish(startId);
        } else {
            s.end(startId);
        }
    }

    /**
     * Android 15+: dataSync 시간 한도 (Service.onTimeout). 몇 초 안에 내리지 않으면 시스템이 앱을 강제 종료한다 — 바로 내린다.
     * 다시 띄우지 않는다. 생성이 돌던 중이었으면 웹뷰를 멈추고(대기열은 그대로) 알린다
     */
    synchronized void onTimeout(Svc s, int startId) {
        noteLocked(s, startId);
        boolean active = wanted && running == s;
        if (running == s) running = null;
        s.releaseWakeLock();
        if (active) {
            lostText = TIMEOUT_TEXT;
            holdIfBackgroundLocked();
        }
        s.finish(startId);
    }

    /** 서비스가 없어졌다 (onDestroy) */
    synchronized void onDestroy(Svc s) {
        s.releaseWakeLock();
        if (lastSvc == s) {
            lastSvc = null;
            lastStartId = -1;
        }
        if (running != s) return;
        // 우리가 내리지 않았는데 없어졌다 (시스템이 내렸다). 그사이 온 진행 소식(update)이 진행 알림을 다시 띄웠을 수 있다 —
        // 서비스 없이 "생성 중" 알림이 남지 않게 지운다 (생성이 이어지면 앱을 열 때 서비스를 다시 띄우며 새로 쓴다)
        running = null;
        if (host != null) host.clearProgress();
        if (wanted) holdIfBackgroundLocked();
    }

    // ── 앱 화면(메인 스레드) ─────────────────────────────────────────────

    /**
     * 앱을 앞으로 가져왔다 — 시스템이 시간 한도를 다시 채운다. 아직 끝나지 않은 생성인데 서비스가 없으면 지금 다시 띄우고,
     * 그다음 웹뷰에 "이어서"를 보낸다
     */
    synchronized void onResume() {
        foreground = true;
        if (wanted && running == null && !starting) ensureServiceLocked();
        releaseLocked();
    }

    synchronized void onPause() {
        foreground = false;
        if (wanted && running == null && !starting) holdIfBackgroundLocked();
    }

    // ── 시험·화면용 ──────────────────────────────────────────────────────

    synchronized boolean isWanted() {
        return wanted;
    }

    synchronized boolean isHeld() {
        return held;
    }

    synchronized boolean isServiceUp() {
        return running != null || starting;
    }

    synchronized boolean isForeground() {
        return foreground;
    }

    // ── 안쪽 (잠금 안에서만) ─────────────────────────────────────────────

    private void noteLocked(Svc s, int startId) {
        if (lastSvc != s || startId > lastStartId) {
            lastSvc = s;
            lastStartId = startId;
        }
    }

    private boolean ensureServiceLocked() {
        if (running != null || starting) return true;
        if (host == null) return false;
        try {
            starting = host.startService(text);
        } catch (RuntimeException e) {
            // Android 12+: 앱이 뒤에 있으면 포그라운드 서비스를 시작할 수 없다
            starting = false;
        }
        return starting;
    }

    private void stopLocked() {
        wanted = false;
        // 끝난 생성 — 멈춰 두었으면 풀어 둔다 (웹뷰도 끝낼 때 스스로 푼다)
        releaseLocked();
        lostText = NO_SERVICE_TEXT;
        Svc s = running;
        running = null;
        if (s != null) {
            s.releaseWakeLock();
            s.finish(lastSvc == s ? lastStartId : -1);
        }
        // 띄우는 중(starting)이면 그 onStart 가 startForeground 를 부른 뒤 스스로 내린다
        if (host != null) host.clearProgress();
    }

    private void holdIfBackgroundLocked() {
        if (foreground || held || host == null) return;
        held = true;
        host.notice(lostText);
        host.hold(true);
    }

    private void releaseLocked() {
        if (!held) return;
        held = false;
        if (host != null) host.hold(false);
    }
}
