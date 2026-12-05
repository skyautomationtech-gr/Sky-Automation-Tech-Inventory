import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Database,
  Power,
  Radio,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  dismissReadSpikeAlerts,
  getFirestoreMeterSnapshot,
  setFirestoreMeterEnabled,
  resetFirestoreMeter,
  subscribeFirestoreMeter,
  type FirestoreMeterSnapshot,
} from '../firebase/meteredFirestore';
import { UserProfile } from '../types';

const IS_DEV = Boolean((import.meta as any)?.env?.DEV);

interface DevFirestoreMeterPanelProps {
  user: UserProfile | null;
}

export const DevFirestoreMeterPanel: React.FC<DevFirestoreMeterPanelProps> = ({ user }) => {
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'offenders' | 'collections' | 'screens' | 'listeners'>('offenders');
  const [snapshot, setSnapshot] = useState<FirestoreMeterSnapshot>(() => getFirestoreMeterSnapshot());

  const isSuperAdmin = user?.role === 'superadmin';

  useEffect(() => {
    if (!IS_DEV || !isSuperAdmin) return;
    setSnapshot(getFirestoreMeterSnapshot());
    const unsub = subscribeFirestoreMeter(() => {
      setSnapshot(getFirestoreMeterSnapshot());
    });
    const onSpike = () => setSnapshot(getFirestoreMeterSnapshot());
    window.addEventListener('sat-firestore-read-spike', onSpike);
    return () => {
      unsub();
      window.removeEventListener('sat-firestore-read-spike', onSpike);
    };
  }, [isSuperAdmin]);

  if (!IS_DEV || !isSuperAdmin) return null;

  const latestSpike = snapshot.spikeAlerts[0];

  return (
    <div className="relative flex items-center gap-1.5 shrink-0">
      {latestSpike && (
        <div
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-[11px] font-semibold"
          title={`Screen "${latestSpike.screen}" triggered ${latestSpike.readsLastMinute} reads in 60s`}
        >
          <AlertTriangle size={12} className="shrink-0 text-rose-500" />
          <button
            type="button"
            onClick={() => {
              if (!snapshot.enabled) setFirestoreMeterEnabled(true);
              setOpen(true);
            }}
            className="underline decoration-dotted cursor-pointer"
          >
            Spike: {latestSpike.screen} ({latestSpike.readsLastMinute}/min)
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

      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title="Dev-only Firestore Usage Meter (Super Admin only, off by default)"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
          snapshot.enabled
            ? 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300'
            : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
        }`}
      >
        <Activity size={13} className={snapshot.enabled ? 'text-amber-500' : 'text-slate-400'} />
        {snapshot.enabled ? (
          <span>
            {snapshot.totalReads}R / {snapshot.totalWrites}W
          </span>
        ) : (
          <span>FS Meter (OFF)</span>
        )}
      </button>

      {open && (
        <div className="fixed right-4 top-18 z-50 w-[min(94vw,640px)] max-h-[80vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden text-xs">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/60">
            <div className="flex items-center gap-2 min-w-0">
              <Database size={15} className="text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="font-bold text-slate-900 dark:text-white truncate">
                  Dev Firestore Usage Meter
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  Super Admin dev tool · Zero Firestore cost · Screen: {snapshot.currentScreen}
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
                {snapshot.enabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => resetFirestoreMeter()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer font-semibold"
              >
                <RotateCcw size={12} />
                Reset
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                aria-label="Close Firestore usage meter"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Summary Row */}
          <div className="grid grid-cols-4 gap-2 p-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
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

          {!snapshot.enabled && (
            <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
              <span>Meter recording is OFF by default. Click ON to record calls.</span>
              <button
                type="button"
                onClick={() => setFirestoreMeterEnabled(true)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold cursor-pointer shrink-0"
              >
                Enable Now
              </button>
            </div>
          )}

          {/* View Tabs */}
          <div className="px-3 pt-2 flex items-center gap-1 border-b border-slate-200 dark:border-slate-800">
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
          </div>

          <div className="p-3 overflow-y-auto flex-1">
            {viewMode === 'offenders' && (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 pr-2">#</th>
                    <th className="py-1.5 pr-2">Screen</th>
                    <th className="py-1.5 pr-2">Collection</th>
                    <th className="py-1.5 pr-2">Listener / Op</th>
                    <th className="py-1.5 text-right pr-2">Reads</th>
                    <th className="py-1.5 text-right pr-2">Writes</th>
                    <th className="py-1.5 text-right">Calls</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.topOffenders.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-400">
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
                        <td className="py-1.5 pr-2 text-slate-700 dark:text-slate-300 truncate max-w-[110px]">
                          {row.screen}
                        </td>
                        <td className="py-1.5 pr-2 font-semibold text-slate-900 dark:text-white truncate max-w-[120px]">
                          {row.collection}
                        </td>
                        <td className="py-1.5 pr-2 text-slate-500 truncate max-w-[150px]">
                          {row.listenerName}
                        </td>
                        <td className="py-1.5 pr-2 text-right font-bold text-slate-900 dark:text-white">
                          {row.reads}
                        </td>
                        <td className="py-1.5 pr-2 text-right text-amber-600 dark:text-amber-400">
                          {row.writes}
                        </td>
                        <td className="py-1.5 text-right text-slate-500">{row.calls}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {viewMode === 'collections' && (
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
                  {(Object.entries(snapshot.byCollection) as Array<[string, { reads: number; writes: number; calls: number; cacheHits: number }]>)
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

            {viewMode === 'screens' && (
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
                  {(Object.entries(snapshot.byScreen) as Array<[string, { reads: number; writes: number; calls: number }]>)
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

            {viewMode === 'listeners' && (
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
                        <span className="text-slate-400 truncate">({lst.collection})</span>
                      </div>
                      <div className="shrink-0 text-slate-600 dark:text-slate-300">
                        {lst.reads}R · {lst.updates}x
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
