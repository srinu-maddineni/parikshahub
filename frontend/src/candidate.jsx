import React, { useState } from "react";
import { Objections } from "./objections";
import {
  RefreshCw,
  FileText,
  Ticket,
  Wallet,
  MessagesSquare,
} from "lucide-react";
import {
  examApi,
  enc,
  go,
  Panel,
  Read,
  Form,
  Field,
  Table,
  download,
  readFileBytes,
  encodeBytes,
} from "./shared";
const items = [
  ["card", "Admit card", Ticket],
  ["results", "Results & marks", FileText],
  ["fees", "Application fee", Wallet],
  ["objections", "Objections", MessagesSquare],
];
function Data({ pairs }) {
  return (
    <dl className="metrics">
      {pairs.map(([a, b]) => (
        <div key={a}>
          <dt>{a}</dt>
          <dd>{b ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
export function Candidate({ session, page }) {
  const [rev, setRev] = useState(0),
    [reference, setReference] = useState("");
  const api = examApi(session, session.exam),
    path = "/candidates/" + enc(session.id),
    active = page === "candidate" ? "card" : page;
  function refresh() {
    setRev((r) => r + 1);
  }
  return (
    <>
      <div className="toolbar">
        <div className="tabs">
          {items.map(([key, label, Icon]) => (
            <button
              className={active === key ? "active" : ""}
              key={key}
              onClick={() => go(key)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        <button className="light" onClick={refresh}>
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>
      {active === "card" && (
        <div className="workgrid">
          <Panel title="My admit card">
            <Read refresh={rev} load={() => api("seating", path + "/card")}>
              {(r) => (
                <>
                  <div className="tag">{r.state.replaceAll("_", " ")}</div>
                  {r.centre && (
                    <Data
                      pairs={[
                        ["Centre", r.centre],
                        ["Shift", r.shift],
                        ["Seat", r.seat],
                        ["Card version", r.version],
                      ]}
                    />
                  )}
                  {r.state === "ready" ? (
                    <Form
                      button="Download admit card"
                      onSubmit={async () => {
                        download(
                          await api(
                            "seating",
                            path + "/card.pdf",
                            "GET",
                            undefined,
                            true,
                          ),
                          "admit-card-" + session.id + ".pdf",
                        );
                        return "PDF downloaded.";
                      }}
                    />
                  ) : (
                    <p>
                      Your card becomes available when allocation and generation
                      finish.
                    </p>
                  )}
                </>
              )}
            </Read>
          </Panel>
          <Panel>
            <Form
              title="Update card photo"
              description="Choose a PNG up to 512 KB and 1024 × 1024 pixels. Updating a photo reissues the card."
              button="Update photo"
              onSubmit={async (d) => {
                const bytes = await readFileBytes(d.photo, 512000);
                await api("seating", path + "/photo", "PUT", { photo: encodeBytes(bytes) });
                refresh();
                return "Photo accepted. Check the new card status.";
              }}
            >
              <Field
                label="Candidate photo"
                name="photo"
                type="file"
                accept="image/png"
              />
            </Form>
          </Panel>
        </div>
      )}
      {active === "fees" && (
        <Panel title="Application fee">
          <Read refresh={rev} load={() => api("registry", path + "/fee")}>
            {(r) => (
              <>
                <Data
                  pairs={[
                    ["Fee status", r.fee],
                    ["Exam fee", r.fee === "waived" ? "₹0" : "₹500"],
                  ]}
                />
                {r.fee === "pending" && (
                  <>
                    <Form
                      button="Pay ₹500"
                      onSubmit={async () => {
                        await api("registry", path + "/pay", "POST", {});
                        refresh();
                        return "Payment submitted.";
                      }}
                    />
                    <Form
                      button="Check payment status"
                      onSubmit={async () => {
                        const s = await api(
                          "registry",
                          path + "/reconcile",
                          "POST",
                          {},
                        );
                        refresh();
                        return s.status;
                      }}
                    />
                  </>
                )}
              </>
            )}
          </Read>
        </Panel>
      )}
      {active === "results" && (
        <>
          <Panel title="Published result">
            <Read
              refresh={rev}
              empty="Your result has not been published."
              load={async () => {
                try {
                  return await api("results", path + "/result");
                } catch (e) {
                  if (e.status === 404) return null;
                  throw e;
                }
              }}
            >
              {(r) => (
                <>
                  <Data
                    pairs={[
                      ["Rank", r.rank],
                      ["Raw marks", r.raw],
                      ["Normalised marks", r.normalised],
                      ["Key version", r.keyVersion],
                      ["Revision", r.revision],
                      ["Selected department", r.department],
                    ]}
                  />
                  <p>{r.reason}</p>
                  {r.changes?.length > 0 && (
                    <>
                      <h3>Why your marks changed</h3>
                      <Table
                        rows={r.changes}
                        columns={[
                          ["question", "Question"],
                          ["answer", "Your answer"],
                          ["before", "Previous key"],
                          ["after", "Final key"],
                          ["delta", "Mark change"],
                        ]}
                      />
                    </>
                  )}
                  <Form
                    button="Download my answer sheet"
                    onSubmit={async () => {
                      download(
                        await api(
                          "marking",
                          path + "/sheet.png",
                          "GET",
                          undefined,
                          true,
                        ),
                        "answer-sheet.png",
                      );
                      return "Sheet downloaded.";
                    }}
                  />
                </>
              )}
            </Read>
          </Panel>
          <Panel title="Revision history">
            <Read refresh={rev} load={() => api("results", path + "/history")}>
              {(rows) => (
                <Table
                  rows={rows.map((r) => ({
                    ...r,
                    raw: r.data.raw,
                    rank: r.data.rank,
                    normalised: r.data.normalised,
                  }))}
                  columns={[
                    ["revision", "Revision"],
                    ["raw", "Raw marks"],
                    ["normalised", "Normalised"],
                    ["rank", "Rank"],
                    ["reason", "Reason"],
                  ]}
                />
              )}
            </Read>
          </Panel>
        </>
      )}
      {active === "objections" && (
        <Objections api={api} path={path + "/objections"} refresh={rev} />
      )}
      {active === "objections" && (
        <div className="workgrid">
          <Panel>
            <Form
              title="File an answer key objection"
              description="Each question costs ₹100. Upheld objections receive a refund."
              button="Submit and pay ₹100"
              onSubmit={async (d) => {
                const r = await api("registry", path + "/objections", "POST", {
                  shift: +d.shift,
                  question: +d.question,
                  reason: d.reason,
                });
                setReference(r.ref);
                refresh();
                return "Objection filed. Reference " + r.ref;
              }}
            >
              <div className="pair">
                <Field
                  label="Shift"
                  name="shift"
                  options={[
                    ["1", "1"],
                    ["2", "2"],
                    ["3", "3"],
                  ]}
                />
                <Field
                  label="Question (1–150)"
                  name="question"
                  type="number"
                  min="1"
                  max="150"
                />
              </div>
              <Field label="Reason" area name="reason" maxLength={500} />
            </Form>
          </Panel>
          <Panel>
            <Form
              title="Check objection payment"
              button="Check status"
              onSubmit={async (d) => {
                const r = await api("registry", path + "/reconcile", "POST", {
                  ref: d.ref.trim(),
                });
                return r.refunded ? "Refunded" : r.status;
              }}
            >
              <Field
                label="Objection reference"
                name="ref"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </Form>
          </Panel>
        </div>
      )}
    </>
  );
}
