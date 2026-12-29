import { useMemo, useState, type CSSProperties } from "react";
import type { PlanOperation, PlanPreview } from "../../shared/types";
import CheckReport from "./CheckReport";
import { groupReview, reviewLevel, reviewTotals } from "../review-selection";
import Icon from "./Icon";
import { formatTransferSize } from "./TransferProgress";

const actions = {
  restore: ["Restore to device", "Restore all"],
  add: ["Add to device", "Select all additions"],
  update: ["Replace on device", "Select all replacements"],
  import: ["Import to library", "Select all imports"],
  remove: ["Remove from device", "Select all removals"],
  publish: ["Publish playlists", "Select all playlists"],
  replace: ["Replace playlists", "Select playlist replacements"],
  retire: ["Remove device playlists", "Select playlist removals"],
  adopt: ["Adopt matching device files", "Select all matches"],
  unmanage: ["Keep on device as unmanaged", "Keep all as unmanaged"],
} satisfies Record<PlanOperation["action"], [string, string]>;

interface Selection {
  selected: ReadonlySet<string>;
  disabled: boolean;
  onSelect: (operations: PlanOperation[], include: boolean) => void;
}

interface Branch extends Selection {
  operations: PlanOperation[];
  prefix: string;
  sharedReason?: string;
}

function ReviewFolder({ operations, prefix, ...selection }: Branch) {
  const [open, setOpen] = useState(false);
  const { available, count, bytes } = reviewTotals(operations, selection.selected);
  const checked = available > 0 && count === available;
  const unavailable = operations.length - available;
  return (
    <>
      <div className="reviewOperation reviewFolder">
        <input
          type="checkbox"
          aria-label={(checked ? "Deselect " : "Select ") + prefix}
          checked={checked}
          ref={(el) => {
            if (el) el.indeterminate = count > 0 && !checked;
          }}
          onChange={() => selection.onSelect(operations, !checked)}
          disabled={selection.disabled || !available}
        />
        <button
          type="button"
          className="reviewDisclosure"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title={prefix}
        >
          <Icon name={open ? "down" : "next"} />
          <span className="operationPath">{prefix.split("/").at(-2)}</span>
          <span className="muted">
            {count.toLocaleString()} / {available.toLocaleString()}
            {unavailable > 0 && " · " + unavailable + " unavailable"}
          </span>
        </button>
        <span className="operationBytes">{formatTransferSize(bytes)}</span>
      </div>
      {open && <ReviewLevel {...selection} prefix={prefix} operations={operations} />}
    </>
  );
}

// Build the next level only when expanded. A large restore can be selected
// without mounting thousands of individual checkboxes.
function ReviewLevel({ operations, prefix, ...selection }: Branch) {
  const { folders, files } = useMemo(() => reviewLevel(operations, prefix), [operations, prefix]);
  return (
    <div
      className="reviewLevel"
      style={{ "--indent": 12 + (prefix.split("/").length - 1) * 18 + "px" } as CSSProperties}
    >
      {[...folders].map(([path, children]) => (
        <ReviewFolder key={path} prefix={path} operations={children} {...selection} />
      ))}
      {files.map((op) => (
        <label className="reviewOperation" key={op.id}>
          <input
            type="checkbox"
            checked={selection.selected.has(op.id)}
            aria-label={actions[op.action][0] + " " + op.relativePath}
            onChange={(event) => selection.onSelect([op], event.target.checked)}
            disabled={selection.disabled || !!op.unavailable}
          />
          <span
            className="operationPath"
            title={
              op.playlist
                ? [
                    op.reason,
                    ...op.playlist.tracks.map(
                      (t) => t.path + (t.requires ? " · transfer required" : " · verified"),
                    ),
                  ].join("\n")
                : op.relativePath
            }
          >
            {op.relativePath.slice(prefix.length)}
            {(op.unavailable || !selection.sharedReason) && (
              <small className={op.unavailable ? "blocked" : undefined}>
                {op.unavailable ?? op.reason}
              </small>
            )}
          </span>
          <span className="operationBytes">{formatTransferSize(op.bytes)}</span>
        </label>
      ))}
    </div>
  );
}

function ReviewGroup({
  operations,
  initiallyOpen,
  ...selection
}: Selection & { operations: PlanOperation[]; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const action = operations[0].action;
  const [title, selectAll] = actions[action];
  const sharedReason = useMemo(
    () =>
      operations.every((op) => op.reason === operations[0].reason)
        ? operations[0].reason
        : undefined,
    [operations],
  );
  const { available, count, bytes, selectedBytes } = reviewTotals(operations, selection.selected);
  const unavailable = operations.length - available;
  return (
    <section className="reviewGroup" data-action={action} aria-label={title}>
      <div className="reviewGroupHeader">
        <button
          type="button"
          className="reviewDisclosure"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? "down" : "next"} />
          <strong>{title}</strong>
          <span className="muted">
            {count.toLocaleString()} of {available.toLocaleString()} selected ·{" "}
            {formatTransferSize(count ? selectedBytes : bytes)}
            {!count && " available"}
          </span>
          {unavailable > 0 && <span className="blocked">{unavailable} unavailable</span>}
        </button>
        <button
          type="button"
          disabled={selection.disabled || count === available}
          onClick={() => selection.onSelect(operations, true)}
          title={"Select all available files in “" + title + "” for review"}
        >
          {selectAll}
        </button>
        <button
          type="button"
          aria-label={"Clear selection for " + title}
          disabled={selection.disabled || count === 0}
          onClick={() => selection.onSelect(operations, false)}
        >
          Clear
        </button>
      </div>
      {open && (
        <>
          {sharedReason && available > 0 && <p className="reviewReason">{sharedReason}</p>}
          <ReviewLevel
            {...selection}
            prefix=""
            operations={operations}
            sharedReason={sharedReason}
          />
        </>
      )}
    </section>
  );
}

export default function ReviewList({ plan, ...selection }: Selection & { plan: PlanPreview }) {
  const groups = useMemo(() => groupReview(plan.operations), [plan.operations]);
  const missingSourceChoices = useMemo(
    () =>
      new Set(
        plan.operations
          .map((operation) => operation.resolutionGroup)
          .filter((group): group is string => Boolean(group)),
      ),
    [plan.operations],
  );
  return (
    <div className="reviewList">
      {plan.checks && <CheckReport stats={plan.checks} />}
      {missingSourceChoices.size > 0 && (
        <p className="reviewReason">
          Some managed files are no longer in the library. For each one, choose either “Remove from
          device” to match the library, or “Keep on device as unmanaged” to retain it without
          blocking future synchronisation.
        </p>
      )}
      {plan.blocked && (
        <div className="planBlock" role="alert">
          <strong>Sync blocked</strong>
          {plan.blockReasons.map((reason) => (
            <span key={reason}>{reason}</span>
          ))}
        </div>
      )}
      {!groups.size && !plan.blocked && (
        <div className="emptyState compact">
          <strong>No changes proposed</strong>
        </div>
      )}
      {(Object.keys(actions) as PlanOperation["action"][]).map((action) => {
        const operations = groups.get(action);
        return (
          operations && (
            <ReviewGroup
              key={action}
              operations={operations}
              initiallyOpen={groups.size === 1}
              {...selection}
            />
          )
        );
      })}
    </div>
  );
}
