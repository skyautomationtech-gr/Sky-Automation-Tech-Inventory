import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Database,
  Power,
  Radio,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  dismissReadSpikeAlerts,
  FINANCE_MAX_READS_PER_MIN,
  getFirestoreMeterSnapshot,
  getScreenReadsLastMinute,
  isFinanceScreenName,
  resetCircuitBreaker,
  resetFinanceQuotaCap,
  resetFirestoreMeter,
  setFirestoreMeterEnabled,
  subscribeFirestoreMeter,
  type FirestoreMeterSnapshot,
} from '../firebase/meteredFirestore';
import {
  KILL_SWITCH_DESCRIPTORS,
  setKillSwitchEnabled,
  setSafeModeEnabled,
  useQuotaGuardConfig,
} from '../firebase/quotaGuardConfig';
import { UserProfile } from '../types';

const IS_DEV = Boolean((import.meta as any)?.env?.DEV);

interface DevFirestoreMeterPanelProps {
  user: UserProfile | null;
}

export const DevFirestoreMeterPanel: React.FC<DevFirestoreMeterPanelProps> = ({ user }) => {
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<
    'offenders' | 'collections' | 'screens' | 'listeners' | 'safemode'
  >('offenders');
  const [snapshot, setSnapshot] = useState<FirestoreMeterSnapshot>(() =>
    getFirestoreMeterSnapshot()
  );
  const guardConfig = useQuotaGuardConfig();

  const isSuperAdmin =
    user?.role === 'superadmin' || (user?.role as string) === 'super_admin';

  useEffect(() => {
    if (!isSuperAdmin) return;
    setSnapshot(getFirestoreMeterSnapshot());
    const unsub = subscribeFirestoreMeter(() => {
      setSnapshot(getFirestoreMeterSnapshot());
    });
    const onSpike = () => setSnapshot(getFirestoreMeterSnapshot());
    const onTrip = () => {
      setSnapshot(getFirestoreMeterSnapshot());
    };
    window.addEventListener('sat-firestore-read-spike', onSpike);
    window.addEventListener('sat-firestore-circuit-breaker', onTrip);
    return () => {
      unsub();
      window.removeEventListener('sat-firestore-read-spike', onSpike);
      window.removeEventListener('sat-firestore-circuit-breaker', onTrip);
    };
  }, [isSuperAdmin]);

  if (!isSuperAdmin) return null;

  const latestSpike = snapshot.spikeAlerts[0];
  const latestTrip = snapshot.circuitBreakerTrips[0];
  const disabledSwitchesCount = Object.values(guardConfig.killSwitches).filter(
    (enabled) => !enabled
  ).length;
  const financeWindowReads = isFinanceScreenName(snapshot.currentScreen)
    ? getScreenReadsLastMinute(snapshot.currentScreen)
    : 0;
  const meterDetailedVisible =
    IS_DEV || snapshot.enabled || isFinanceScreenName(snapshot.currentScreen);

  return (
    <div className="relative flex items-center gap-1.5 shrink-0">
      {/* Circuit Breaker Banner Pill (Visible in both DEV and PROD if loop tripped) */}
      {latestTrip && (
        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-600 text-white text-[11px] font-bold shadow-sm animate-pulse"
          title={`Circuit Breaker stopped ${latestTrip.callSite} (${latestTrip.callsIn10s} calls in 10s)`}
        >
          <AlertOctagon size={13} className="shrink-0" />
          <button
            type="button"
            onClick={() => {
              setViewMode('offenders');
              setOpen(true);
            }}
            className="underline decoration-dotted cursor-pointer"
          >
            LOOP STOPPED: {latestTrip.functionName} ({latestTrip.callsIn10s}/10s)
          </button>
          <button
            type="button"
            onClick={() => resetCircuitBreaker()}
            aria-label="Reset circuit breaker"
            title="Clear circuit breaker alert"
            className="hover:opacity-80 cursor-pointer"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* Safe Mode Status Badge */}
      {guardConfig.safeMode && (
        <button
          type="button"
          onClick={() => {
            setViewMode('safemode');
            setOpen(true);
          }}
          title="Safe Mode active: all background Firestore jobs & listeners disabled"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-500/50 text-amber-800 dark:text-amber-200 text-[11px] font-bold cursor-pointer"
        >
          <ShieldAlert size={12} className="text-amber-600 dark:text-amber-300 shrink-0" />
          <span>SAFE MODE</span>
        </button>
      )}

      {/* Read Spike / Cap Warning */}
      {(meterDetailedVisible || Boolean(latestSpike)) && latestSpike && (
        <div
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-[11px] font-semibold"
          title={`Screen "${latestSpike.screen}" triggered ${latestSpike.readsLastMinute} reads in 60s`}
        >
          <AlertTriangle size={12} className="shrink-0 text-rose-500" />
          <button
            type="button"
            onClick={() => {
              if (!snapshot.enabled) setFirestoreMeterEnabled(true);
              setViewMode('offenders');
              setOpen(true);
            }}
            className="underline decoration-dotted cursor-pointer"
          >
            {isFinanceScreenName(latestSpike.screen) &&
            latestSpike.readsLastMinute >= FINANCE_MAX_READS_PER_MIN
              ? `CAP HIT: ${latestSpike.screen} (${latestSpike.readsLastMinute}/min)`
              : `Spike: ${latestSpike.screen} (${latestSpike.readsLastMinute}/min)`}
          </button>
          <button
            type="button"
            onClick={() => dismissReadSpikeAlerts()}
            aria-label="Dismiss read spike warning"
            className="hover:text-rose-900 dark:hover:text-white cursor-pointer"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* Trigger Button (Dev Meter / ?meter=1 / Finance Usage Monitor) */}
      <button
        type="button"
        onClick={() => {
          if (!meterDetailedVisible) setViewMode('safemode');
          setOpen((prev) => !prev);
        }}
        title="Firestore Quota Guard & Live Usage Meter (Super Admin only, ?meter=1)"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
          latestTrip
            ? 'bg-red-500/15 border-red-500/50 text-red-700 dark:text-red-300'
            : snapshot.enabled
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300'
              : guardConfig.safeMode || disabledSwitchesCount > 0
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300'
                : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
        }`}
      >
        <Activity size={13} className={snapshot.enabled ? 'text-amber-500' : 'text-slate-400'} />
        {snapshot.enabled ? (
          <span>
            {snapshot.totalReads}R / {snapshot.totalWrites}W
          </span>
        ) : (
          <span>{IS_DEV ? 'FS Guard' : 'Quota Guard'}</span>
        )}
      </button>

      {open && (
        <div className="fixed right-4 top-18 z-50 w-[min(96vw,780px)] max-h-[82vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden text-xs">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/60">
            <div className="flex items-center gap-2 min-w-0">
              <Database size={15} className="text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="font-bold text-slate-900 dark:text-white truncate">
                  Firestore Quota Guard & Call-Site Meter
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  Super Admin · Local-only config (0 reads) · Screen: {snapshot.currentScreen}
                  {isFinanceScreenName(snapshot.currentScreen)
                    ? ` · Finance 60s window: ${financeWindowReads}/${FINANCE_MAX_READS_PER_MIN}`
                    : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setFirestoreMeterEnabled(!snapshot.enabled)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold cursor-pointer border ${
                  snapshot.enabled
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                    : 'bg-slate-200 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Power size={12} />
                Meter: {snapshot.enabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetFirestoreMeter();
                  resetFinanceQuotaCap();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer font-semibold"
              >
                <RotateCcw size={12} />
                Reset
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                aria-label="Close Firestore meter"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Circuit Breaker Trips Alert */}
          {snapshot.circuitBreakerTrips.length > 0 && (
            <div className="px-4 py-2.5 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertOctagon size={14} className="text-red-600 shrink-0" />
                  <span>
                    Circuit Breaker Halted {snapshot.circuitBreakerTrips.length} Runaway Call Site(s) (&gt;30 calls / 10s)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => resetCircuitBreaker()}
                  className="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-semibold cursor-pointer"
                >
                  Clear All
                </button>
              </div>
              {snapshot.circuitBreakerTrips.map((trip) => (
                <div
                  key={trip.callSite}
                  className="font-mono text-[11px] bg-white/70 dark:bg-slate-900/60 px-2 py-1 rounded border border-red-200/70 dark:border-red-800/50 flex items-center justify-between gap-2"
                >
                  <span className="truncate">
                    {trip.callSite} · {trip.op} on <b>{trip.collection}</b> ({trip.callsIn10s}/10s, {trip.blockedAttempts} blocked)
                  </span>
                  <button
                    type="button"
                    onClick={() => resetCircuitBreaker(trip.callSite)}
                    className="text-red-700 dark:text-red-300 underline cursor-pointer shrink-0"
                  >
                    Re-arm
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Summary Row */}
          {meterDetailedVisible && (
            <div className="grid grid-cols-5 gap-2 p-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">
                <div className="text-[10px] text-slate-500">Calls</div>
                <div className="text-base font-bold font-mono text-slate-900 dark:text-white">
                  {snapshot.totalCalls.toLocaleString()}
                </div>
              </div>
              <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">
                <div className="text-[10px] text-slate-500">Reads</div>
                <div className="text-base font-bold font-mono text-slate-900 dark:text-white">
                  {snapshot.totalReads.toLocaleString()}
                </div>
              </div>
              <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">
                <div className="text-[10px] text-slate-500">Writes</div>
                <div className="text-base font-bold font-mono text-slate-900 dark:text-white">
                  {snapshot.totalWrites.toLocaleString()}
                </div>
              </div>
              <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">
                <div className="text-[10px] text-slate-500">Cache Hits</div>
                <div className="text-base font-bold font-mono text-emerald-600 dark:text-emerald-400">
                  {snapshot.totalCacheHits.toLocaleString()}
                </div>
              </div>
              <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">
                <div className="text-[10px] text-slate-500">Active Listeners</div>
                <div className="text-base font-bold font-mono text-amber-600 dark:text-amber-400">
                  {snapshot.activeListeners.length}
                </div>
              </div>
            </div>
          )}

          {!snapshot.enabled && viewMode !== 'safemode' && (
            <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
              <span>Meter recording is OFF by default in non-Finance views. Use ?meter=1 or click Enable Meter.</span>
              <button
                type="button"
                onClick={() => setFirestoreMeterEnabled(true)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold cursor-pointer shrink-0"
              >
                Enable Meter
              </button>
            </div>
          )}

          {/* View Tabs */}
          <div className="px-3 pt-2 flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800">
            {meterDetailedVisible && (
              <>
                {[
                  { id: 'offenders', label: 'Top 10 Offenders' },
                  { id: 'collections', label: 'Collections' },
                  { id: 'screens', label: 'Screens' },
                  { id: 'listeners', label: `Listeners (${snapshot.activeListeners.length})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setViewMode(tab.id as any)}
                    className={`px-2.5 py-1.5 rounded-t-lg font-semibold cursor-pointer border-b-2 transition-colors ${
                      viewMode === tab.id
                        ? 'border-amber-500 text-amber-600 dark:text-amber-400 bg-amber-500/5'
                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </>
            )}
            <button
              type="button"
              onClick={() => setViewMode('safemode')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-t-lg font-semibold cursor-pointer border-b-2 transition-colors ${
                viewMode === 'safemode'
                  ? 'border-sky-500 text-sky-600 dark:text-sky-400 bg-sky-500/5'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <SlidersHorizontal size={12} />
              Safe Mode &amp; Kill Switches
            </button>
          </div>

          <div className="p-3 overflow-y-auto flex-1">
            {viewMode === 'offenders' && meterDetailedVisible && (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 pr-2">#</th>
                    <th className="py-1.5 pr-2">Call Site (File / Fn)</th>
                    <th className="py-1.5 pr-2">Op</th>
                    <th className="py-1.5 pr-2">Collection</th>
                    <th className="py-1.5 pr-2">Screen</th>
                    <th className="py-1.5 text-right pr-2">Calls</th>
                    <th className="py-1.5 text-right pr-2">Reads</th>
                    <th className="py-1.5 text-right">Writes</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.topOffenders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-400">
                        No Firestore operations recorded yet.
                      </td>
                    </tr>
                  ) : (
                    snapshot.topOffenders.map((row, idx) => (
                      <tr
                        key={row.key}
                        className="border-b border-slate-100 dark:border-slate-800/60 font-mono text-[11px]"
                      >
                        <td className="py-1.5 pr-2 text-slate-400">{idx + 1}</td>
                        <td
                          className="py-1.5 pr-2 text-slate-800 dark:text-slate-200 truncate max-w-[230px]"
                          title={row.callSite}
                        >
                          {row.callSite}
                        </td>
                        <td className="py-1.5 pr-2 text-slate-500">{row.op}</td>
                        <td className="py-1.5 pr-2 font-semibold text-slate-900 dark:text-white truncate max-w-[110px]">
                          {row.collection}
                        </td>
                        <td className="py-1.5 pr-2 text-slate-500 truncate max-w-[90px]">
                          {row.screen}
                        </td>
                        <td className="py-1.5 pr-2 text-right text-sky-600 dark:text-sky-400 font-semibold">
                          {row.calls}
                        </td>
                        <td className="py-1.5 pr-2 text-right font-bold text-slate-900 dark:text-white">
                          {row.reads}
                        </td>
                        <td className="py-1.5 text-right text-amber-600 dark:text-amber-400">
                          {row.writes}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {viewMode === 'collections' && meterDetailedVisible && (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 pr-2">Collection</th>
                    <th className="py-1.5 text-right pr-2">Reads</th>
                    <th className="py-1.5 text-right pr-2">Writes</th>
                    <th className="py-1.5 text-right pr-2">Cache</th>
                    <th className="py-1.5 text-right">Calls</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    Object.entries(snapshot.byCollection) as Array<
                      [string, { reads: number; writes: number; calls: number; cacheHits: number }]
                    >
                  )
                    .sort((a, b) => b[1].reads + b[1].writes - (a[1].reads + a[1].writes))
                    .map(([col, stats]) => (
                      <tr
                        key={col}
                        className="border-b border-slate-100 dark:border-slate-800/60 font-mono text-[11px]"
                      >
                        <td className="py-1.5 pr-2 font-semibold text-slate-900 dark:text-white">
                          {col}
                        </td>
                        <td className="py-1.5 pr-2 text-right">{stats.reads}</td>
                        <td className="py-1.5 pr-2 text-right text-amber-600 dark:text-amber-400">
                          {stats.writes}
                        </td>
                        <td className="py-1.5 pr-2 text-right text-emerald-600">{stats.cacheHits}</td>
                        <td className="py-1.5 text-right text-slate-500">{stats.calls}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}

            {viewMode === 'screens' && meterDetailedVisible && (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 pr-2">Screen</th>
                    <th className="py-1.5 text-right pr-2">Reads</th>
                    <th className="py-1.5 text-right pr-2">Writes</th>
                    <th className="py-1.5 text-right">Calls</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    Object.entries(snapshot.byScreen) as Array<
                      [string, { reads: number; writes: number; calls: number }]
                    >
                  )
                    .sort((a, b) => b[1].reads + b[1].writes - (a[1].reads + a[1].writes))
                    .map(([scr, stats]) => (
                      <tr
                        key={scr}
                        className="border-b border-slate-100 dark:border-slate-800/60 font-mono text-[11px]"
                      >
                        <td className="py-1.5 pr-2 font-semibold text-slate-900 dark:text-white">
                          {scr}
                        </td>
                        <td className="py-1.5 pr-2 text-right">{stats.reads}</td>
                        <td className="py-1.5 pr-2 text-right text-amber-600 dark:text-amber-400">
                          {stats.writes}
                        </td>
                        <td className="py-1.5 text-right text-slate-500">{stats.calls}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}

            {viewMode === 'listeners' && meterDetailedVisible && (
              <div className="space-y-1.5">
                {snapshot.activeListeners.length === 0 ? (
                  <div className="py-6 text-center text-slate-400">
                    No active onSnapshot listeners attached.
                  </div>
                ) : (
                  snapshot.activeListeners.map((lst) => (
                    <div
                      key={lst.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 font-mono text-[11px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Radio size={12} className="text-emerald-500 shrink-0" />
                        <span className="font-semibold text-slate-900 dark:text-white truncate">
                          {lst.listenerName}
                        </span>
                        <span className="text-slate-400 truncate" title={lst.callSite}>
                          {lst.callSite}
                        </span>
                      </div>
                      <div className="shrink-0 text-slate-600 dark:text-slate-300">
                        {lst.reads}R · {lst.updates}x
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {viewMode === 'safemode' && (
              <div className="space-y-3">
                <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      {guardConfig.safeMode ? (
                        <ShieldAlert size={14} className="text-amber-600" />
                      ) : (
                        <ShieldCheck size={14} className="text-emerald-600" />
                      )}
                      <span>Safe Mode (URL: ?safe=1)</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                      Disables ALL background Firestore jobs, listeners, heartbeats, auto closings, and startup scans. Views load on demand via Refresh.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSafeModeEnabled(!guardConfig.safeMode)}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer shrink-0 ${
                      guardConfig.safeMode
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-100'
                    }`}
                  >
                    {guardConfig.safeMode ? 'SAFE MODE: ON' : 'OFF'}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {KILL_SWITCH_DESCRIPTORS.map((sw) => {
                    const effectiveEnabled = guardConfig.killSwitches[sw.key];
                    const rawEnabled = guardConfig.rawKillSwitches[sw.key];
                    return (
                      <div
                        key={sw.key}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40 flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {sw.label}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {sw.description}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                            flag: {sw.key}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={guardConfig.safeMode}
                          onClick={() => setKillSwitchEnabled(sw.key, !rawEnabled)}
                          className={`px-2 py-1 rounded-md text-[10px] font-bold shrink-0 cursor-pointer disabled:opacity-50 ${
                            effectiveEnabled
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30'
                          }`}
                        >
                          {guardConfig.safeMode
                            ? 'SAFE OFF'
                            : rawEnabled
                              ? 'ON'
                              : 'KILLED'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
