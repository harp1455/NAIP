package io.github.harp1455.naip;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * GenerationJob(생성 서비스를 띄우고 내리는 순서)을 데스크톱 JVM 에서 돌려 본다 (tests/generation-job.test.ts 가 javac 로
 * 빌드해 시나리오 하나씩 실행). 시스템(ActivityManager)은 AOSP ActiveServices 의 규칙대로 흉내 낸다:
 * - startForegroundService 는 서비스 기록에 "startForeground 를 기다림"(fgRequired)을 남기고, onStartCommand 는 앱의 메인
 *   스레드 큐로 나중에 온다.
 * - fgRequired 가 남은 채 서비스를 내리면(stopSelf·stopService) 앱을 강제 종료한다 (SERVICE_FOREGROUND_CRASH_MSG).
 * - startForeground 는 fgRequired 를 먼저 지운 뒤 시간 한도·뒤 시작 제한을 보고 던진다 (setServiceForegroundInnerLocked).
 * - stopSelf(startId) 는 그 뒤에 온 시작이 있으면 내리지 않는다 (stopSelfResult).
 * - 앱이 뒤에 있으면 startForegroundService 가 던진다 (Android 12+), 시간 한도는 앱을 앞으로 가져오면 다시 찬다.
 * 실패하면 이유를 찍고 1로 끝난다.
 */
public final class GenerationJobCheck {

    static final class Sys implements GenerationJob.Host {
        final GenerationJob job;
        /** 시작된 서비스 기록이 있다 */
        boolean exists;
        /** startForegroundService 뒤 startForeground 를 기다리는 중 */
        boolean fgRequired;
        /** 포그라운드 서비스로 돈다 (진행 알림이 떠 있다) */
        boolean fg;
        int lastId;
        int nextId = 1;
        FakeSvc inst;
        /** 앱의 메인 스레드로 올 서비스 콜백 */
        final ArrayDeque<Object[]> main = new ArrayDeque<>();
        /** 앱이 뒤에 있어 포그라운드 서비스를 시작할 수 없다 */
        boolean blockStart;
        /** dataSync 시간 한도가 다 됐다 (앱을 앞으로 가져오면 다시 찬다) */
        boolean limitSpent;
        String crash;
        int startCalls;
        boolean jsHeld;
        int stopRequests;
        /** 진행 알림(ID_PROGRESS)이 떠 있다 — 서비스 없이 남으면 지울 수 없는 알림이 된다 */
        boolean progressShown;
        final List<String> notices = new ArrayList<>();
        final List<String> log = new ArrayList<>();

        Sys() {
            this(new GenerationJob());
        }

        /** 같은 GenerationJob 에 붙는 새 플러그인(새 웹뷰) */
        Sys(GenerationJob job) {
            this.job = job;
            job.attach(this);
        }

        @Override
        public boolean startService(String text) {
            startCalls++;
            if (blockStart) throw new IllegalStateException("ForegroundServiceStartNotAllowedException");
            if (!exists) {
                exists = true;
                inst = new FakeSvc(this);
            }
            fgRequired = true;
            int id = nextId++;
            lastId = id;
            main.add(new Object[] { "start", inst, id });
            log.add("startService#" + id);
            return true;
        }

        @Override
        public void hold(boolean held) {
            jsHeld = held;
            log.add(held ? "hold" : "release");
        }

        @Override
        public void notice(String text) {
            notices.add(text);
            log.add("notice");
        }

        @Override
        public void clearProgress() {
            if (!fg) progressShown = false;
        }

        @Override
        public boolean requestStop() {
            stopRequests++;
            return true;
        }

        /** 알림의 "중지" — PendingIntent.getService 라 보통 startService 다 */
        void tapStop() {
            if (!exists) {
                exists = true;
                inst = new FakeSvc(this);
            }
            int id = nextId++;
            lastId = id;
            main.add(new Object[] { "stopAction", inst, id });
        }

        /** 메인 스레드가 쌓인 서비스 콜백 하나를 돈다 */
        boolean step() {
            Object[] m = main.poll();
            if (m == null) return false;
            FakeSvc s = (FakeSvc) m[1];
            int id = (Integer) m[2];
            switch ((String) m[0]) {
                case "start":
                    job.onStart(s, id);
                    break;
                case "stopAction":
                    job.onStopAction(s, id);
                    break;
                default:
                    job.onDestroy(s);
            }
            return true;
        }

        void drain() {
            while (step()) {}
        }

        /** Android 15+ 시간 한도 — 포그라운드 서비스가 돌고 앱이 뒤에 있을 때만 (앱이 앞에 있으면 시스템이 다시 센다) */
        void timeout() {
            if (!fg || !exists || job.isForeground()) throw new AssertionError("timeout only fires for a running service in the background");
            limitSpent = true;
            job.onTimeout(inst, lastId);
        }

        /** 사용자가 앱을 앞으로 가져왔다 — 시간 한도가 다시 차고 서비스를 시작할 수 있다 */
        void resume() {
            limitSpent = false;
            blockStart = false;
            job.onResume();
        }

        /** 앱이 뒤로 갔다 (Android 12+ 는 이제 포그라운드 서비스를 새로 시작할 수 없다) */
        void pause() {
            blockStart = true;
            job.onPause();
        }
    }

    static final class FakeSvc implements GenerationJob.Svc {
        final Sys sys;
        boolean wake;

        FakeSvc(Sys sys) {
            this.sys = sys;
        }

        @Override
        public void goForeground(String text) {
            if (!sys.exists || sys.inst != this) throw new AssertionError("startForeground on a service that is gone");
            // AOSP: 기다림 표시를 먼저 지우고, 그다음 시간 한도·뒤 시작 제한을 보고 던진다
            sys.fgRequired = false;
            if (sys.limitSpent) throw new IllegalStateException("Time limit already exhausted for foreground service type dataSync");
            sys.fg = true;
            sys.progressShown = true;
            sys.log.add("foreground");
        }

        @Override
        public void finish(int startId) {
            if (sys.inst == this) {
                sys.fg = false;
                sys.progressShown = false;
            }
            end(startId);
        }

        @Override
        public void end(int startId) {
            if (!sys.exists || sys.inst != this) return;
            if (startId >= 0 && startId != sys.lastId) return;
            if (sys.fgRequired && sys.crash == null) sys.crash = "Context.startForegroundService() did not then call Service.startForeground()";
            sys.exists = false;
            sys.fg = false;
            sys.fgRequired = false;
            sys.progressShown = false;
            sys.log.add("stopped#" + startId);
            sys.main.add(new Object[] { "destroy", this, 0 });
        }

        @Override
        public void holdWakeLock() {
            wake = true;
        }

        @Override
        public void releaseWakeLock() {
            wake = false;
        }

        @Override
        public void progress(String text, int done, int total) {
            if (!sys.fg) sys.log.add("ORPHAN progress " + text);
            sys.progressShown = true;
        }
    }

    static void fail(String why) {
        System.out.println(why);
        System.exit(1);
    }

    static void check(boolean ok, String why) {
        if (!ok) fail(why);
    }

    /** 메인 스레드를 다 돈 뒤: 앱이 죽지 않았고, 끝난 생성의 서비스·알림이 남지 않았고, 웹뷰의 멈춤이 맞다 */
    static void settled(Sys sys, String where) {
        sys.drain();
        check(sys.crash == null, where + ": app killed: " + sys.crash);
        for (String l : sys.log) check(!l.startsWith("ORPHAN"), where + ": " + l);
        boolean wanted = sys.job.isWanted();
        check(wanted || (!sys.exists && !sys.fg), where + ": finished run left a service (exists=" + sys.exists + ", fg=" + sys.fg + ") " + sys.log);
        check(wanted || !sys.progressShown, where + ": finished run left the progress notification");
        check(!sys.progressShown || sys.fg, where + ": progress notification with no foreground service behind it " + sys.log);
        check(!sys.fg || sys.inst.wake || !wanted, where + ": running service without wake lock");
        check(sys.inst == null || sys.fg || !sys.inst.wake, where + ": wake lock held without a running service");
        boolean shouldHold = wanted && !sys.job.isForeground() && !sys.fg;
        check(sys.jsHeld == shouldHold, where + ": web view held=" + sys.jsHeld + ", expected " + shouldHold + " " + sys.log);
        // 앱이 열려 있고 시스템이 허락하면 서비스가 돈다 (한도가 아직 찼으면 앱을 연 동안만 이어진다)
        if (wanted && sys.job.isForeground() && !sys.limitSpent && !sys.blockStart) check(sys.fg, where + ": app is open, run is going, but no service " + sys.log);
    }

    /** 생성을 시작해 서비스가 돌고, 앱은 뒤로 갔다 */
    static Sys runningInBackground() {
        Sys sys = new Sys();
        sys.resume();
        check(sys.job.start("1/10장"), "start failed");
        sys.drain();
        check(sys.fg, "service did not go foreground");
        sys.pause();
        return sys;
    }

    // ── 시나리오 ───────────────────────────────────────────────────────────

    /** C17 (a) 의 바탕: 띄우자마자 끝나도(onStartCommand 전에 stopJob) startForeground 를 먼저 부르고 내린다 */
    static void stopBeforeStartCommand() {
        Sys sys = new Sys();
        sys.resume();
        sys.job.start("준비 중");
        sys.job.stop();
        check(sys.exists && !sys.fg, "stop must not bring the service down from outside while it waits for startForeground");
        settled(sys, "stopBeforeStartCommand");
        check(sys.log.indexOf("foreground") >= 0 && sys.log.indexOf("foreground") < sys.log.indexOf("stopped#1"), "startForeground must come first " + sys.log);
    }

    /** C17 (a): 시간 한도 뒤 앱을 열어 다시 띄우는 사이에 생성이 끝났다 */
    static void stopRacesRestartOnResume() {
        Sys sys = runningInBackground();
        sys.timeout();
        settled(sys, "after timeout");
        sys.resume(); // 메인 스레드: 다시 띄움 (onStartCommand 는 아직)
        check(sys.startCalls == 2, "resume should restart the service");
        sys.job.stop(); // 플러그인 스레드: 웹뷰가 마지막 장을 받고 끝냈다
        settled(sys, "stopRacesRestartOnResume");
    }

    /** C17 (b): 생성이 먼저 끝났으면 앱을 열어도 서비스를 다시 띄우지 않는다 (남은 진행 알림·wake lock 없음) */
    static void stopBeforeResumeDoesNotRestart() {
        Sys sys = runningInBackground();
        sys.timeout();
        sys.job.stop();
        sys.resume();
        check(sys.startCalls == 1, "a finished run must not be restarted on resume");
        settled(sys, "stopBeforeResumeDoesNotRestart");
    }

    /** 앱을 연 뒤의 메인 스레드 일 사이 어디에 stopJob 이 끼어도 (모든 순서) 앱이 죽지 않고 서비스가 남지 않는다 */
    static void everyStopPositionAfterTimeout() {
        for (int at = 0; at < 12; at++) {
            Sys sys = runningInBackground();
            sys.timeout();
            sys.drain();
            int step = 0;
            boolean stopped = false;
            if (at == step++) {
                sys.job.stop();
                stopped = true;
            }
            sys.resume();
            while (true) {
                if (!stopped && at == step) {
                    sys.job.stop();
                    stopped = true;
                }
                step++;
                if (!sys.step()) break;
            }
            if (!stopped) sys.job.stop();
            settled(sys, "everyStopPositionAfterTimeout@" + at);
        }
    }

    /** 처음 시작 뒤의 메인 스레드 일 사이 어디에 stopJob·새 startJob 이 끼어도 */
    static void everyStopStartPositionOnFreshRun() {
        for (int at = 0; at < 8; at++) {
            for (int restart = 0; restart < 2; restart++) {
                Sys sys = new Sys();
                sys.resume();
                sys.job.start("a");
                int step = 0;
                boolean done = false;
                while (true) {
                    if (!done && at == step) {
                        sys.job.stop();
                        if (restart == 1) sys.job.start("b");
                        done = true;
                    }
                    step++;
                    if (!sys.step()) break;
                }
                if (!done) {
                    sys.job.stop();
                    if (restart == 1) sys.job.start("b");
                }
                settled(sys, "everyStopStartPositionOnFreshRun@" + at + "/" + restart);
                if (restart == 1) check(sys.fg, "the new run must have its service @" + at + " " + sys.log);
                sys.job.stop();
                settled(sys, "everyStopStartPositionOnFreshRun-end@" + at + "/" + restart);
            }
        }
    }

    /** 시간 한도: 바로 내리고, 웹뷰를 멈추고(대기열은 웹뷰가 그대로 둔다), 한 번 알린다. 뒤이은 진행 소식은 알림을 다시 띄우지 않는다 */
    static void timeoutHoldsAndNotifies() {
        Sys sys = runningInBackground();
        sys.timeout();
        check(!sys.fg, "service must leave the foreground on timeout");
        check(sys.jsHeld, "web view must be told to hold");
        check(sys.notices.size() == 1 && sys.notices.get(0).equals(GenerationJob.TIMEOUT_TEXT), "timeout notice " + sys.notices);
        check(sys.startCalls == 1, "must not restart in the background");
        sys.job.update("2/10장", 1, 10);
        settled(sys, "timeoutHoldsAndNotifies");
        check(!sys.progressShown, "progress notification came back after timeout");
        // 앱을 연다: 서비스를 다시 띄운 다음에 "이어서"
        sys.resume();
        int restart = sys.log.indexOf("startService#" + 2);
        check(restart >= 0 && restart < sys.log.lastIndexOf("release"), "restart must come before release " + sys.log);
        settled(sys, "timeoutHoldsAndNotifies-resumed");
        check(!sys.jsHeld && sys.fg, "resumed run");
        sys.job.stop();
        settled(sys, "timeoutHoldsAndNotifies-done");
    }

    /** 생성이 끝난(stopJob) 뒤 늦게 온 onTimeout 은 완료 알림을 덮지 않는다 */
    static void lateTimeoutAfterStopIsQuiet() {
        Sys sys = runningInBackground();
        FakeSvc s = sys.inst;
        int id = sys.lastId;
        sys.job.stop();
        sys.job.onTimeout(s, id);
        check(sys.notices.isEmpty(), "late timeout must not post a notice " + sys.notices);
        settled(sys, "lateTimeoutAfterStopIsQuiet");
    }

    /** 앱을 열었지만 시간 한도가 아직 찬 채(startForeground 가 던짐) — 앱을 죽이지 않고 서비스만 내린다 */
    static void refusedStartForegroundDoesNotCrash() {
        Sys sys = runningInBackground();
        sys.timeout();
        sys.blockStart = false; // 앱이 앞에 왔다 — 시작은 되지만, 시스템이 아직 한도를 다시 채우지 않았다 (limitSpent 그대로)
        sys.job.onResume();
        settled(sys, "refusedStartForegroundDoesNotCrash");
        check(!sys.fg && sys.job.isWanted(), "run stays wanted without a service");
        // 다시 뒤로 가면 멈추고 알린다 (서비스가 돌아오기 전이라 여전히 시간 한도 때문이다)
        sys.pause();
        settled(sys, "refusedStartForegroundDoesNotCrash-paused");
        check(sys.notices.size() == 2 && sys.notices.get(1).equals(GenerationJob.TIMEOUT_TEXT), "time-limit notice again " + sys.notices);
        sys.resume();
        settled(sys, "refusedStartForegroundDoesNotCrash-resumed");
        check(sys.fg, "service is back once the system allows it");
        sys.job.stop();
        settled(sys, "refusedStartForegroundDoesNotCrash-done");
    }

    /** 생성을 누르고 바로 다른 앱으로 갔다 (Android 12+ 는 뒤에서 포그라운드 서비스 시작을 막는다) */
    static void blockedStartInBackgroundHolds() {
        Sys sys = new Sys();
        sys.resume();
        sys.pause();
        check(!sys.job.start("준비 중"), "start in the background should report failure");
        settled(sys, "blockedStartInBackgroundHolds");
        check(sys.jsHeld && sys.notices.size() == 1, "held with a notice");
        sys.resume();
        settled(sys, "blockedStartInBackgroundHolds-resumed");
        check(sys.fg && !sys.jsHeld, "service started on resume, released");
        sys.job.stop();
        settled(sys, "blockedStartInBackgroundHolds-done");
    }

    /** 알림의 "중지": 웹뷰에 전하고 "중지하는 중…" — 서비스는 웹뷰가 끝낸다. 끝난 뒤 늦게 온 중지는 서비스만 내린다 */
    static void notificationStop() {
        Sys sys = runningInBackground();
        sys.tapStop();
        sys.drain();
        check(sys.stopRequests == 1 && sys.fg, "stop request delivered, service still up");
        sys.job.stop();
        settled(sys, "notificationStop");
        // 끝난 뒤에 누른 중지 (알림이 늦게 지워졌다)
        sys.tapStop();
        settled(sys, "notificationStop-stale");
        check(sys.stopRequests == 1, "stale stop must not reach the web view");
        // 중지와 stopJob 이 엇갈린 경우
        Sys b = runningInBackground();
        b.tapStop();
        b.job.stop();
        settled(b, "notificationStop-crossed");
        check(b.stopRequests == 0, "crossed stop must not reach the web view");
    }

    /** 시간 한도로 내린 뒤 남은 알림의 중지 — 웹뷰에 전하고 남은 서비스를 내린다 */
    static void notificationStopAfterTimeout() {
        Sys sys = runningInBackground();
        sys.tapStop(); // 한도 직전에 눌렀다
        sys.timeout();
        sys.drain();
        check(sys.stopRequests == 1, "stop delivered");
        sys.job.stop();
        settled(sys, "notificationStopAfterTimeout");
    }

    /** 새 웹뷰(플러그인)가 올라오면 그 전 생성은 없다 — 서비스를 내리고 앱을 열어도 다시 띄우지 않는다 */
    static void newWebViewDropsOldRun() {
        Sys sys = runningInBackground();
        sys.timeout();
        // 같은 GenerationJob 에 새 플러그인이 붙는다
        GenerationJob job = sys.job;
        Sys fresh = new Sys(job);
        check(!job.isWanted(), "old run must be dropped");
        job.onResume();
        check(fresh.startCalls == 0 && sys.startCalls == 1, "must not restart the old run");
        sys.drain();
        check(sys.crash == null && !sys.fg, "old service gone");
    }

    /** 액티비티가 없어지면(플러그인이 내려감) 그 생성의 서비스를 내린다 — 띄우는 중이어도 앱이 죽지 않는다 */
    static void activityDestroyed() {
        for (int at = 0; at < 4; at++) {
            Sys sys = new Sys();
            sys.resume();
            sys.job.start("a");
            for (int i = 0; i < at; i++) sys.step();
            sys.job.onPause();
            sys.job.detach(sys);
            settled(sys, "activityDestroyed@" + at);
            check(!sys.job.isWanted(), "run must end with its web view");
            // 새 액티비티가 올라와도 그 생성을 다시 띄우지 않는다
            sys.job.attach(sys);
            sys.resume();
            check(sys.startCalls == 1, "must not restart a run whose web view is gone");
        }
        // 이미 새 플러그인이 붙었으면 늦게 내려간 옛 플러그인은 새 생성을 건드리지 않는다
        Sys a = new Sys();
        a.resume();
        GenerationJob job = a.job;
        Sys b = new Sys(job);
        job.onResume();
        check(job.start("new"), "new run starts");
        b.drain();
        job.detach(a);
        check(job.isWanted() && b.fg, "stale detach must keep the new run");
        job.stop();
        b.drain();
        check(b.crash == null && !b.fg && !b.exists, "new run ends cleanly");
    }

    /** 진행 소식마다 wake lock 을 다시 잡고, 서비스가 없으면 아무것도 하지 않는다 */
    static void updateOnlyWithService() {
        Sys sys = new Sys();
        sys.resume();
        sys.job.update("x", 0, 1);
        check(!sys.progressShown, "no progress before a run");
        sys.job.start("a");
        sys.job.update("1/2", 0, 2); // onStartCommand 전 — 아직 알림을 쓰지 않는다 (startForeground 가 쓴다)
        check(!sys.progressShown, "no progress before startForeground");
        sys.drain();
        sys.inst.wake = false;
        sys.job.update("2/2", 1, 2);
        check(sys.inst.wake && sys.progressShown, "update refreshes the wake lock");
        sys.job.stop();
        settled(sys, "updateOnlyWithService");
    }

    /**
     * 시스템이 도는 서비스를 내렸다 (프로세스는 산다 — 배터리 제한 등). 포그라운드 알림은 시스템이 지우지만, onDestroy 가
     * 메인 스레드에 오기 전에 온 진행 소식(update)은 진행 알림을 다시 띄운다 — onDestroy 가 그것을 지우고, 뒤에 있으면
     * 멈추고 알린다. 앱을 열면 서비스를 다시 띄워 이어서 한다
     */
    static void systemTeardownClearsProgress() {
        for (int late = 0; late < 2; late++) {
            Sys sys = runningInBackground();
            FakeSvc dead = sys.inst;
            sys.exists = false;
            sys.fg = false;
            sys.progressShown = false;
            sys.main.add(new Object[] { "destroy", dead, 0 });
            if (late == 1) sys.job.update("2/10장", 1, 10);
            sys.drain();
            check(!sys.progressShown, "progress notification left without a service @" + late + " " + sys.log);
            check(
                sys.jsHeld && sys.notices.size() == 1 && sys.notices.get(0).equals(GenerationJob.NO_SERVICE_TEXT),
                "held with a notice @" + late + " " + sys.notices
            );
            // onDestroy 뒤의 진행 소식은 알림을 쓰지 않는다
            sys.job.update("3/10장", 2, 10);
            check(!sys.progressShown, "update after teardown posted progress @" + late);
            // onDestroy 전의 진행 소식은 시스템이 내린 줄 모르고 쓴 것 (ORPHAN) — 위에서 지운 것을 봤으니 기록에서 뺀다
            sys.log.removeIf(l -> l.startsWith("ORPHAN"));
            settled(sys, "systemTeardownClearsProgress@" + late);
            sys.resume();
            settled(sys, "systemTeardownClearsProgress-resumed@" + late);
            check(sys.fg && !sys.jsHeld && sys.startCalls == 2, "service back on resume @" + late + " " + sys.log);
            sys.job.stop();
            settled(sys, "systemTeardownClearsProgress-done@" + late);
        }
    }

    public static void main(String[] args) {
        String name = args.length > 0 ? args[0] : "";
        switch (name) {
            case "stopBeforeStartCommand":
                stopBeforeStartCommand();
                break;
            case "stopRacesRestartOnResume":
                stopRacesRestartOnResume();
                break;
            case "stopBeforeResumeDoesNotRestart":
                stopBeforeResumeDoesNotRestart();
                break;
            case "everyStopPositionAfterTimeout":
                everyStopPositionAfterTimeout();
                break;
            case "everyStopStartPositionOnFreshRun":
                everyStopStartPositionOnFreshRun();
                break;
            case "timeoutHoldsAndNotifies":
                timeoutHoldsAndNotifies();
                break;
            case "lateTimeoutAfterStopIsQuiet":
                lateTimeoutAfterStopIsQuiet();
                break;
            case "refusedStartForegroundDoesNotCrash":
                refusedStartForegroundDoesNotCrash();
                break;
            case "blockedStartInBackgroundHolds":
                blockedStartInBackgroundHolds();
                break;
            case "notificationStop":
                notificationStop();
                break;
            case "notificationStopAfterTimeout":
                notificationStopAfterTimeout();
                break;
            case "newWebViewDropsOldRun":
                newWebViewDropsOldRun();
                break;
            case "activityDestroyed":
                activityDestroyed();
                break;
            case "updateOnlyWithService":
                updateOnlyWithService();
                break;
            case "systemTeardownClearsProgress":
                systemTeardownClearsProgress();
                break;
            default:
                fail("unknown scenario " + name);
        }
        System.exit(0);
    }
}
