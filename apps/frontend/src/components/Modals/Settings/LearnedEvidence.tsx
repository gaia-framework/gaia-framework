import type { LearnedMemory } from "@gaia-framework/browser-sdk";
import { FiBookmark, FiCheckSquare, FiClock, FiExternalLink, FiList, FiUser } from "react-icons/fi";

const kinds = {
  semantic: { label: "Fact", icon: FiBookmark },
  episodic: { label: "Experience", icon: FiClock },
  procedural: { label: "Procedure", icon: FiList },
  prospective: { label: "Commitment", icon: FiCheckSquare },
  user_model: { label: "Preference", icon: FiUser },
} satisfies Record<LearnedMemory["kind"], { label: string; icon: typeof FiUser }>;

const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function EvidenceDate({ value }: Readonly<{ value: number | string }>) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {timestamp.format(date)}
    </time>
  );
}

function MemorySource({ source }: Readonly<{ source: Pick<LearnedMemory, "conversationId" | "messageId"> }>) {
  const conversation = "/conversations/" + encodeURIComponent(source.conversationId);
  const href = source.messageId
    ? conversation + "?messageId=" + encodeURIComponent(source.messageId)
    : conversation;
  return (
    <a className="memory-settings__source-link" href={href} target="_blank" rel="noreferrer">
      {source.messageId ? "Open source message" : "Source conversation"}
      <FiExternalLink aria-hidden="true" />
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

function readableLabel(name: string) {
  return name.charAt(0).toUpperCase() + name.slice(1).replaceAll("_", " ");
}

export function LearnedEvidence({ item, projectName }: Readonly<{ item: LearnedMemory; projectName?: string }>) {
  const kind = kinds[item.kind];
  const Icon = kind?.icon;
  const label =
    item.kind === "user_model" && item.state === "observed"
      ? "Observed choice"
      : (kind?.label ?? readableLabel(item.kind));

  return (
    <>
      <div className="memory-settings__record-header">
        <strong className="memory-settings__kind">
          {Icon && <Icon aria-hidden="true" />}
          {label}
        </strong>
        {item.state !== "observed" && <span>{readableLabel(item.state)}</span>}
        {item.supersededAt != null && <span className="memory-settings__badge">Earlier version</span>}
        {item.pinned && <span className="memory-settings__badge">Pinned</span>}
        <span className="memory-settings__scope">
          {item.projectId ? (projectName ?? "Project") : "Personal"}
        </span>
      </div>
      <div className="memory-settings__quote">{item.quote}</div>
      {item.verification && (
        <div className="memory-settings__support">
          <strong>Your verification</strong>
          <div>{item.verification}</div>
        </div>
      )}
      <div className="memory-settings__source">
        <span>
          {item.basis === "owner_correction" ? "Corrected by you" : "From your message"} ·{" "}
          <EvidenceDate value={item.observedAt} />
        </span>
        <MemorySource source={item} />
      </div>
      {item.support?.map((link, index) => (
        <div className="memory-settings__support" key={link.messageId + index}>
          <strong>{readableLabel(link.role)}</strong>
          <div>{link.quote}</div>
          <div className="memory-settings__source">
            {link.observedAt !== undefined && <EvidenceDate value={link.observedAt} />}
            <MemorySource source={link} />
          </div>
        </div>
      ))}
      {item.actions?.map((action) => (
        <div className="memory-settings__support" key={action.resourceId}>
          <strong>
            {readableLabel(action.kind)} · {readableLabel(action.status)}
          </strong>
          {action.deliveryStatus && <div>Delivery · {readableLabel(action.deliveryStatus)}</div>}
          {action.deliveryReceipt && <EvidenceDate value={action.deliveryReceipt.at} />}
          {action.executionReceipt && (
            <div>
              Last execution · {readableLabel(action.executionReceipt.status)} ·{" "}
              <EvidenceDate value={action.executionReceipt.at} />
            </div>
          )}
        </div>
      ))}
    </>
  );
}
