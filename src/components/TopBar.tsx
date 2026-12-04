import { Suspense, useState } from "react";
import { Menu, MenuItem } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import Bot from "lucide-react/icons/bot";
import ChevronDown from "lucide-react/icons/chevron-down";
import Download from "lucide-react/icons/download";
import Inbox from "lucide-react/icons/inbox";
import Loader2 from "lucide-react/icons/loader-circle";
import Mic from "lucide-react/icons/mic";
import MicOff from "lucide-react/icons/mic-off";
import Settings from "lucide-react/icons/settings";
import type { DialogueSession } from "@shared/schemas/models";
import type { SessionSummary } from "@/lib/api";
import type { InboxItem, InboxSummary } from "@/lib/inbox";
import { preloadOnIntent } from "@/components/panels";
import { Skeleton } from "@/components/Skeleton";
import { formatTime } from "@/lib/format";
import { lazyWithPreload } from "@/lib/lazy";

// The session switcher only shows once opened; it loads on hover or focus
const { Component: SessionMenu, preloadOnIntent: preloadSessionMenu } = lazyWithPreload(() =>
  import("./SessionMenu").then((m) => m.SessionMenu)
);

// The inbox popover only shows once opened; it loads on hover or focus
const { Component: InboxMenu, preloadOnIntent: preloadInboxMenu } = lazyWithPreload(() =>
  import("./InboxMenu").then((m) => m.InboxMenu)
);

/** The exporters only load when the user picks one from the Export menu. */
const loadExport = () => import("@/lib/export");

interface TopBarProps {
  /** The open session; undefined while it loads (title shows a skeleton, actions are disabled). */
  session?: DialogueSession;
  /** All sessions for the switcher; undefined while the list loads. */
  sessions?: SessionSummary[];
  isListening: boolean;
  micLevel: number;
  isTranscribing: boolean;
  isDemoRunning: boolean;
  speechMessage?: string;
  speechProgress?: number;
  speechElapsedSec?: number;
  mapperBusy: boolean;
  mapperMessage?: string;
  mapperProgress?: number;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (title: string) => void;
  onToggleMic: () => void;
  onStopTranscribing: () => void;
  onStopDemo: () => void;
  onOpenAgentModal: () => void;
  onOpenSettings: () => void;
  inboxItems: InboxItem[];
  inboxSummary: InboxSummary;
  onDismissInboxItem: (id: string) => void;
  onMarkAllInboxRead: () => void;
  onClearInbox: () => void;
  onHighlightNodes: (ids: string[]) => void;
}

export function TopBar({
  session,
  sessions,
  isListening,
  micLevel,
  isTranscribing,
  isDemoRunning,
  speechMessage,
  speechProgress,
  speechElapsedSec,
  mapperBusy,
  mapperMessage,
  mapperProgress,
  onSelectSession,
  onCreateSession,
  onDeleteSession,
  onRenameSession,
  onToggleMic,
  onStopTranscribing,
  onStopDemo,
  onOpenAgentModal,
  onOpenSettings,
  inboxItems,
  inboxSummary,
  onDismissInboxItem,
  onMarkAllInboxRead,
  onClearInbox,
  onHighlightNodes,
}: TopBarProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed && session && trimmed !== session.title) {
      onRenameSession(trimmed);
    }
  };

  return (
    <header className="h-14 border-b border-stone-200/90 bg-white/95 backdrop-blur px-4 flex items-center justify-between gap-3 z-30 shrink-0">
      {/* Left: Brand + Session Selector */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <img
            src="/twig.png"
            alt="Dialogger"
            className="w-6 h-6 object-contain"
          />
          <span className="font-display font-semibold text-[17px] tracking-tight text-stone-900">
            Dialogger
          </span>
        </div>

        <span className="text-stone-300 select-none">/</span>

        {/* Session Dropdown + Inline Rename */}
        <div className="relative flex items-center gap-1 min-w-0">
          <Menu
            offsetTop={40}
            className="w-80 bg-white border border-stone-200 rounded-xl shadow-lg py-1.5"
            trigger={(menuTrigger) =>
              editingTitle ? (
                <input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitTitle();
                    if (e.key === "Escape") setEditingTitle(false);
                  }}
                  className="text-sm font-medium text-stone-900 bg-stone-100 px-2 py-1 rounded-md border border-blue-400 outline-none w-64"
                />
              ) : (
                <Tooltip content="Click to switch sessions · Double-click to rename">
                  <button
                    type="button"
                    {...menuTrigger}
                    {...preloadSessionMenu}
                    onDoubleClick={() => {
                      if (!session) return;
                      setTitleDraft(session.title);
                      setEditingTitle(true);
                    }}
                    className="cursor-pointer flex items-center gap-1.5 text-sm font-medium text-stone-800 hover:text-stone-950 hover:bg-stone-100 px-2 py-1 rounded-md transition truncate max-w-[260px]"
                  >
                    {session ? (
                      <span className="truncate">{session.title}</span>
                    ) : (
                      <Skeleton className="w-36 h-4" />
                    )}
                    <ChevronDown className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                  </button>
                </Tooltip>
              )
            }
          >
            {/* The menu body loads on demand (hover or focus on the title preloads it) */}
            {(close) => (
              <Suspense fallback={null}>
                <SessionMenu
                  sessions={sessions}
                  activeSessionId={session?.id}
                  onSelect={onSelectSession}
                  onCreate={onCreateSession}
                  onDelete={onDeleteSession}
                  onClose={close}
                />
              </Suspense>
            )}
          </Menu>
        </div>

        {/* Live Status Pill (visible on all screens; shows determinate or indeterminate progress) */}
        {(isListening || isTranscribing || isDemoRunning || mapperBusy) && (() => {
          const showingMapper = mapperBusy;
          const statusLabel = showingMapper
            ? mapperMessage || "Mapping…"
            : speechMessage ||
              (isListening
                ? "Listening…"
                : isDemoRunning
                  ? "Live demo…"
                  : "Transcribing…");
          const activeProgress = showingMapper ? mapperProgress : speechProgress;
          const determinatePct =
            activeProgress !== undefined
              ? Math.min(100, Math.max(0, Math.round(activeProgress * 100)))
              : null;
          const showProgressBar = determinatePct !== null || isTranscribing || mapperBusy;

          return (
            <div className="flex flex-col gap-1 px-2.5 py-1 rounded-xl bg-stone-100 border border-stone-200 text-xs text-stone-700">
              <div className="flex items-center gap-2">
                {isTranscribing || mapperBusy ? (
                  <Loader2 className="w-3 h-3 text-blue-600 animate-spin shrink-0" />
                ) : (
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isListening
                        ? "bg-rose-500 animate-pulse"
                        : "bg-amber-500 animate-pulse"
                    }`}
                  />
                )}
                <Tooltip content={statusLabel}>
                  <span className="truncate max-w-[140px] sm:max-w-[260px]">
                    {statusLabel}
                  </span>
                </Tooltip>
                {!showingMapper &&
                  isTranscribing &&
                  determinatePct === null &&
                  (speechElapsedSec ?? 0) > 0 && (
                    <span className="shrink-0 font-mono-code text-[11px] text-stone-500 tabular-nums">
                      {formatTime(speechElapsedSec!)}
                    </span>
                  )}
                {(isTranscribing || mapperBusy) && (
                  <Tooltip content="Stop processing and keep everything mapped so far">
                    <button
                      type="button"
                      onClick={onStopTranscribing}
                      className="cursor-pointer ml-0.5 px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 hover:bg-rose-200 text-[10px] font-semibold shrink-0"
                    >
                      Stop
                    </button>
                  </Tooltip>
                )}
                {!isTranscribing && isDemoRunning && (
                  <Tooltip content="Stop live demo playback">
                    <button
                      type="button"
                      onClick={onStopDemo}
                      className="cursor-pointer ml-0.5 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 hover:bg-amber-200 text-[10px] font-semibold shrink-0"
                    >
                      Stop
                    </button>
                  </Tooltip>
                )}
              </div>
              {showProgressBar && (
                <div
                  className="h-1 w-full rounded-full bg-stone-200 overflow-hidden"
                  role="progressbar"
                  aria-valuenow={determinatePct ?? undefined}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  {determinatePct !== null ? (
                    <div
                      className="h-full bg-blue-500 rounded-full transition-all duration-300"
                      style={{ width: `${determinatePct}%` }}
                    />
                  ) : (
                    <div className="h-full w-2/5 bg-blue-500 rounded-full animate-progress-indeterminate" />
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* Right: Primary Controls */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Live Mic Button */}
        <Tooltip content="Stream live microphone audio through Nemotron 3.5 ASR + Nemotron 3 Diarization">
          <button
            type="button"
            onClick={onToggleMic}
            disabled={!session}
            className={`cursor-pointer disabled:cursor-not-allowed inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition border disabled:opacity-50 ${
              isListening
                ? "bg-rose-600 text-white border-rose-700 shadow-sm hover:bg-rose-700"
                : "bg-stone-900 text-white border-stone-900 hover:bg-stone-800"
            }`}
          >
            {isListening ? (
              <>
                <MicOff className="w-3.5 h-3.5" />
                <span>Stop Mic</span>
                <span className="flex items-end gap-0.5 h-3 ml-0.5">
                  {[0.3, 0.65, 1].map((t, idx) => (
                    <span
                      key={idx}
                      className="w-0.5 rounded-full bg-white/90 transition-all duration-75"
                      style={{
                        height: `${Math.max(25, Math.min(100, micLevel * 100 * (0.7 + t * 0.6)))}%`,
                      }}
                    />
                  ))}
                </span>
              </>
            ) : (
              <>
                <Mic className="w-3.5 h-3.5" />
                <span>Live Mic</span>
              </>
            )}
          </button>
        </Tooltip>

        {/* Agent API Button */}
        <Tooltip content="Agent API — Connect an AI agent or model to drive this live Dialogue Map" label>
          <button
            type="button"
            onClick={onOpenAgentModal}
            disabled={!session}
            {...preloadOnIntent("agent")}
            className="cursor-pointer disabled:cursor-not-allowed p-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 hover:bg-blue-100 transition disabled:opacity-50"
          >
            <Bot className="w-4 h-4" />
          </button>
        </Tooltip>

        {/* Export Menu */}
        <div className="relative">
          <Menu
            offsetTop={40}
            align="right"
            className="w-52 bg-white border border-stone-200 rounded-xl shadow-lg py-1.5 text-xs"
            trigger={(menuTrigger) => (
              <Tooltip content="Export" label>
                <button
                  type="button"
                  {...menuTrigger}
                  disabled={!session}
                  className="cursor-pointer disabled:cursor-not-allowed p-1.5 rounded-lg bg-white border border-stone-200 text-stone-600 hover:bg-stone-50 hover:text-stone-900 transition disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                </button>
              </Tooltip>
            )}
          >
            <MenuItem
              onSelect={() => {
                if (session) void loadExport().then((m) => m.exportMapAsSvg(session));
              }}
            >
              Vector Graphic (.svg)
            </MenuItem>
            <MenuItem
              onSelect={() => {
                if (session) void loadExport().then((m) => m.exportMapAsMarkdown(session));
              }}
            >
              Conklin IBIS Outline (.md)
            </MenuItem>
            <MenuItem
              disabled={!session || session.turns.length === 0}
              onSelect={() => {
                if (session) void loadExport().then((m) => m.exportTranscriptAsText(session));
              }}
            >
              Transcript (.txt)
            </MenuItem>
            <MenuItem
              onSelect={() => {
                if (session) void loadExport().then((m) => m.exportSessionAsJson(session));
              }}
            >
              Full Session Bundle (.json)
            </MenuItem>
          </Menu>
        </div>

        {/* Inbox Popover (Notifications, Warnings, Errors) */}
        <div className="relative">
          <Menu
            offsetTop={40}
            align="right"
            className="w-[380px] max-w-[calc(100vw-16px)] bg-white border border-stone-200 rounded-xl shadow-lg"
            onOpenChange={(open) => {
              if (!open && inboxSummary.unread > 0) onMarkAllInboxRead();
            }}
            trigger={(menuTrigger) => {
              const severity = inboxSummary.highestUnreadSeverity;
              const triggerStyle =
                severity === "error"
                  ? "bg-rose-50 border-rose-300 text-rose-700 hover:bg-rose-100"
                  : severity === "warning"
                    ? "bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100"
                    : severity === "info"
                      ? "bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100"
                      : "bg-white border-stone-200 text-stone-600 hover:bg-stone-50 hover:text-stone-900";
              const badgeStyle =
                severity === "error"
                  ? "bg-rose-600 text-white"
                  : severity === "warning"
                    ? "bg-amber-500 text-white"
                    : "bg-blue-600 text-white";
              const inboxTooltip =
                inboxSummary.unread > 0
                  ? `Inbox (${inboxSummary.unread} unread)`
                  : inboxSummary.total > 0
                    ? `Inbox (${inboxSummary.total} ${inboxSummary.total === 1 ? "item" : "items"})`
                    : "Inbox — Notifications, warnings, and errors";
              return (
                <Tooltip content={inboxTooltip} label>
                  <button
                    type="button"
                    {...menuTrigger}
                    {...preloadInboxMenu}
                    className={`cursor-pointer relative p-1.5 rounded-lg border transition ${triggerStyle}`}
                  >
                    <Inbox className="w-4 h-4" />
                    {inboxSummary.unread > 0 && (
                      <span
                        className={`absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold leading-4 text-center shadow-xs ${badgeStyle}`}
                      >
                        {inboxSummary.unread > 9 ? "9+" : inboxSummary.unread}
                      </span>
                    )}
                  </button>
                </Tooltip>
              );
            }}
          >
            {(close) => (
              <Suspense fallback={null}>
                <InboxMenu
                  items={inboxItems}
                  summary={inboxSummary}
                  onDismiss={onDismissInboxItem}
                  onMarkAllRead={onMarkAllInboxRead}
                  onClearAll={onClearInbox}
                  onHighlightNodes={onHighlightNodes}
                  onClose={close}
                />
              </Suspense>
            )}
          </Menu>
        </div>

        {/* Settings */}
        <Tooltip content="Speech models (Nemotron 3 / Parakeet) & Dialogue Mapper settings" label>
          <button
            type="button"
            onClick={onOpenSettings}
            disabled={!session}
            {...preloadOnIntent("settings")}
            className="cursor-pointer disabled:cursor-not-allowed p-1.5 rounded-lg bg-white border border-stone-200 text-stone-600 hover:bg-stone-50 hover:text-stone-900 transition disabled:opacity-50"
          >
            <Settings className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
