import React, { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";

export type ClientDeclarationSnapshot = {
  schemaVersion: 2;
  declarationId: string;
  revision: number;
  rows: Record<string, string>[];
  metadata: Record<string, unknown>[];
  financeInputs: {
    etsPriceEur: string;
    priceSource: "user_planning_scenario" | "ec_quarterly_published";
    effectiveQuarter?: string;
    correctionFactor?: string;
    ytdCoveredTonnes?: string;
    fullYearComplete?: boolean;
  };
  updatedAt: string;
};

type ProposalCardData = {
  id: string;
  declarationId: string;
  baseRevision: number;
  status: "pending" | "applied" | "dismissed" | "stale";
  title: string;
  patch: {
    rowIndex: number;
    rowId: string;
    field: string;
    value: string;
    rationale: string;
  };
  before: {
    value: string;
    errorCount: number;
    grossEmissions: string;
    indicativeNetLiabilityEur: string | null;
  };
  after: {
    value: string;
    errorCount: number;
    grossEmissions: string;
    indicativeNetLiabilityEur: string | null;
  };
};

type AdvisorStatePayload = {
  declaration?: ClientDeclarationSnapshot | null;
  proposals?: ProposalCardData[];
};

export type MountOptions = {
  roomId: string;
  getDeclaration: () => ClientDeclarationSnapshot;
  onApplyDeclaration: (next: ClientDeclarationSnapshot) => void;
  onClose: () => void;
};

const TOOL_LABELS: Record<string, string> = {
  inspect_declaration: "Inspecting active declaration & 2026 cost model",
  lookup_cn_benchmark: "Looking up EU Annex I default & SEFA benchmarks",
  propose_declaration_update: "Preparing guided update proposal",
  draft_supplier_chase: "Drafting supplier data-gap follow-up",
};

function toolNameFromPart(part: Record<string, unknown>): string {
  if (typeof part.toolName === "string") return part.toolName;
  if (typeof part.type === "string" && part.type.startsWith("tool-")) {
    return part.type.slice(5);
  }
  return "tool";
}

function AdvisorApp({
  roomId,
  getDeclaration,
  onApplyDeclaration,
  onClose,
  syncTick,
}: MountOptions & { syncTick: number }) {
  const [input, setInput] = useState("");
  const [proposals, setProposals] = useState<ProposalCardData[]>([]);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string>("");
  const [connected, setConnected] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const agent = useAgent<AdvisorStatePayload>({
    agent: "CbamAdvisorAgent",
    name: roomId,
    onOpen: () => setConnected(true),
    onClose: () => setConnected(false),
    onStateUpdate: (state) => {
      if (Array.isArray(state?.proposals)) {
        setProposals(state.proposals);
      }
    },
  });

  const { messages, sendMessage, status, stop, clearHistory, error } =
    useAgentChat({
      agent,
    });

  const isStreaming = status === "submitted" || status === "streaming";
  const currentDecl = getDeclaration();

  // Sync declaration and hydrate any existing proposals whenever advisor connects or declaration updates
  useEffect(() => {
    if (!connected) return;
    const snap = getDeclaration();
    if (snap && snap.rows.length) {
      agent.call("syncDeclaration", [snap]).catch(() => undefined);
    }
    agent
      .call("getAdvisorSummary", [])
      .then((res) => {
        const data = res as { proposals?: ProposalCardData[] } | null;
        if (Array.isArray(data?.proposals)) setProposals(data.proposals);
      })
      .catch(() => undefined);
  }, [connected, syncTick, agent, getDeclaration]);

  // Auto-scroll on new messages / streaming deltas
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, proposals, isStreaming]);

  // Focus input on mount & Escape key to close drawer
  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function handleSend(promptText?: string) {
    const text = (promptText ?? input).trim();
    if (!text || isStreaming) return;
    setActionNotice("");
    if (!promptText) setInput("");
    try {
      const snap = getDeclaration();
      if (connected && snap.rows.length) {
        await agent.call("syncDeclaration", [snap]).catch(() => undefined);
      }
      await sendMessage({
        role: "user",
        parts: [{ type: "text", text }],
      });
    } catch (err) {
      setActionNotice(
        err instanceof Error ? err.message : "Could not send message.",
      );
    }
  }

  async function handleApply(proposal: ProposalCardData) {
    if (busyProposalId) return;
    setBusyProposalId(proposal.id);
    setActionNotice("");
    try {
      const snap = getDeclaration();
      const res = (await agent.call("applyProposal", [
        proposal.id,
        snap.revision,
      ])) as {
        ok?: boolean;
        declaration?: ClientDeclarationSnapshot;
      };
      if (res?.declaration) {
        onApplyDeclaration(res.declaration);
        setActionNotice(`Applied "${proposal.title}". Declaration recalculated.`);
      }
    } catch (err) {
      setActionNotice(
        err instanceof Error ? err.message : "Could not apply proposal.",
      );
    } finally {
      setBusyProposalId(null);
    }
  }

  async function handleDismiss(proposal: ProposalCardData) {
    if (busyProposalId) return;
    setBusyProposalId(proposal.id);
    setActionNotice("");
    try {
      await agent.call("dismissProposal", [proposal.id]);
      setActionNotice(`Dismissed "${proposal.title}".`);
    } catch (err) {
      setActionNotice(
        err instanceof Error ? err.message : "Could not dismiss proposal.",
      );
    } finally {
      setBusyProposalId(null);
    }
  }

  const cnPreview = currentDecl.rows[0]?.cn || "No CN";
  const pendingProposals = proposals.filter((p) => p.status === "pending");

  const starterPrompts = [
    "Review my active declaration, explain any flagged rules, and estimate 2026 CBAM cost.",
    "Compare my mill's emissions against 2026 EU default values and markup.",
    "Draft a supplier follow-up email for any missing installation actuals.",
  ];

  return (
    <div className="advisor-shell" role="dialog" aria-label="CBAM Filing Advisor">
      <div className="advisor-head">
        <div>
          <strong className="advisor-title">CBAM Filing Advisor</strong>
          <div className="advisor-context-pill">
            <span>
              CN {cnPreview} · {currentDecl.rows.length} item
              {currentDecl.rows.length === 1 ? "" : "s"} · rev{" "}
              {currentDecl.revision}
            </span>
            <span className={connected ? "advisor-dot ok" : "advisor-dot"}>
              {connected ? "Connected" : "Connecting…"}
            </span>
          </div>
        </div>
        <div className="advisor-head-actions">
          <button
            type="button"
            className="advisor-btn-subtle"
            onClick={() => {
              clearHistory();
              setActionNotice("Started a fresh conversation. Your declaration was not changed.");
            }}
            disabled={isStreaming}
          >
            New thread
          </button>
          <button
            type="button"
            className="advisor-btn-subtle"
            onClick={onClose}
            aria-label="Close advisor"
          >
            Close
          </button>
        </div>
      </div>

      <div className="advisor-messages" ref={scrollRef} aria-live="polite">
        {messages.length === 0 && (
          <div className="advisor-empty">
            <p>
              Ask about Reg. (EU) 2023/956 findings, 2026 free-allocation SEFA
              adjustments, EU default markups, or supplier data gaps.
            </p>
            <div className="advisor-starters">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="advisor-starter-chip"
                  onClick={() => handleSend(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          const parts = Array.isArray(msg.parts) ? msg.parts : [];
          return (
            <div
              key={msg.id}
              className={
                isUser ? "advisor-msg advisor-msg-user" : "advisor-msg advisor-msg-assistant"
              }
            >
              <div className="advisor-msg-role">
                {isUser ? "You" : "CBAM Advisor"}
              </div>
              <div className="advisor-msg-body">
                {parts.map((part, idx) => {
                  const p = part as Record<string, unknown>;
                  if (p.type === "text" && typeof p.text === "string") {
                    return (
                      <div key={idx} className="advisor-text">
                        {p.text}
                      </div>
                    );
                  }
                  if (
                    typeof p.type === "string" &&
                    (p.type.startsWith("tool-") || p.type === "dynamic-tool")
                  ) {
                    const name = toolNameFromPart(p);
                    const state = String(p.state || "running");
                    const done =
                      state === "output-available" || state === "result";
                    const failed = state === "output-error";
                    return (
                      <div key={idx} className="advisor-tool-card">
                        <span className={done ? "tool-badge done" : "tool-badge"}>
                          {done ? "Checked" : failed ? "Notice" : "Running…"}
                        </span>
                        <span>{TOOL_LABELS[name] || name}</span>
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </div>
          );
        })}

        {pendingProposals.map((prop) => (
          <div key={prop.id} className="advisor-proposal-card">
            <div className="proposal-head">
              <strong>{prop.title}</strong>
              <span className="proposal-badge">Awaiting confirmation</span>
            </div>
            <p className="proposal-rationale">{prop.patch.rationale}</p>
            <div className="proposal-diff">
              <div>
                <span>Field</span>
                <code>{prop.patch.field}</code>
              </div>
              <div>
                <span>Change</span>
                <code>
                  {prop.before.value || "(empty)"} → {prop.after.value}
                </code>
              </div>
              <div>
                <span>Findings</span>
                <code>
                  {prop.before.errorCount} → {prop.after.errorCount}
                </code>
              </div>
              <div>
                <span>Indicative net</span>
                <code>
                  {prop.before.indicativeNetLiabilityEur
                    ? `€${prop.before.indicativeNetLiabilityEur}`
                    : "Incomplete"}{" "}
                  →{" "}
                  {prop.after.indicativeNetLiabilityEur
                    ? `€${prop.after.indicativeNetLiabilityEur}`
                    : "Incomplete"}
                </code>
              </div>
            </div>
            <div className="proposal-actions">
              <button
                type="button"
                className="primary"
                disabled={busyProposalId === prop.id}
                onClick={() => handleApply(prop)}
              >
                {busyProposalId === prop.id ? "Applying…" : "Confirm & Apply"}
              </button>
              <button
                type="button"
                disabled={busyProposalId === prop.id}
                onClick={() => handleDismiss(prop)}
              >
                Dismiss
              </button>
            </div>
          </div>
        ))}

        {isStreaming && (
          <div className="advisor-thinking" role="status">
            <span className="thinking-dots" aria-hidden="true" />
            <span>Analyzing declaration…</span>
          </div>
        )}

        {(actionNotice || error) && (
          <div className="advisor-notice" role="status">
            {actionNotice || error?.message}
          </div>
        )}
      </div>

      <form
        className="advisor-composer"
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
      >
        <textarea
          ref={inputRef}
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder="Ask about CBAM rules, 2026 default markups, or propose a scenario update…"
          aria-label="Ask CBAM Filing Advisor"
          maxLength={3500}
        />
        <div className="advisor-composer-actions">
          {isStreaming ? (
            <button type="button" onClick={() => stop()}>
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="primary"
              disabled={!input.trim()}
            >
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

let activeRoot: Root | null = null;
let activeOptions: MountOptions | null = null;
let syncCounter = 0;

export function mountAdvisor(container: HTMLElement, options: MountOptions) {
  activeOptions = options;
  if (!activeRoot) {
    activeRoot = createRoot(container);
  }
  syncCounter++;
  activeRoot.render(<AdvisorApp {...options} syncTick={syncCounter} />);
}

export function notifyDeclarationChanged() {
  if (!activeRoot || !activeOptions) return;
  syncCounter++;
  activeRoot.render(<AdvisorApp {...activeOptions} syncTick={syncCounter} />);
}

declare global {
  interface Window {
    ClearCBAMAdvisor?: {
      mount: typeof mountAdvisor;
      notifyDeclarationChanged: typeof notifyDeclarationChanged;
    };
  }
}

window.ClearCBAMAdvisor = {
  mount: mountAdvisor,
  notifyDeclarationChanged,
};
