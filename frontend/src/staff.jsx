import React, { useState } from "react";
import { Objections } from "./objections";
import { RefreshCw } from "lucide-react";
import {
  Field,
  Form,
  Panel,
  Read,
  Table,
  enc,
  examApi,
  encodeBytes,
  readFileBytes,
  download,
} from "./shared";
const areas = {
  admin: ["Exam setup", "Seats", "Scoring", "Publication", "Departments"],
  hub: ["Attendance", "Upload sheets"],
  reviewer: ["Review queue", "Scoring", "Objections"],
  department: ["Selections"],
};
const shiftOptions = [
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
];
const idField = (label, name = "id") => (
  <Field label={label} name={name} maxLength={64} />
);
function Scoring({ api, refresh, bump }) {
  return (
    <div className="workgrid">
      <Panel>
        <Form
          title="Record an answer key"
          description="Enter 150 comma-separated answers per shift. Use A–D, combined answers such as AB, or DROP."
          button="Save key version"
          onSubmit={async (d) => {
            const papers = {};
            for (const s of ["1", "2", "3"]) {
              papers[s] = d["s" + s]
                .toUpperCase()
                .trim()
                .split(/[\s,]+/);
              if (papers[s].length !== 150)
                throw Error("Shift " + s + " needs 150 answers.");
            }
            await api("marking", "/keys/" + d.version, "PUT", {
              papers,
              final: d.stage === "final",
              reason: d.reason,
            });
            bump();
            return "Key saved. Scoring is queued.";
          }}
        >
          <div className="pair">
            <Field label="Version" name="version" type="number" min="1" />
            <Field
              label="Stage"
              name="stage"
              options={[
                ["provisional", "Provisional"],
                ["final", "Final"],
              ]}
            />
          </div>
          {["1", "2", "3"].map((s) => (
            <Field
              key={s}
              label={"Shift " + s + " answers"}
              name={"s" + s}
              area
            />
          ))}
          <Field label="Reason for version" name="reason" />
        </Form>
      </Panel>
      <Panel title="Scoring progress">
        <Read refresh={refresh} load={() => api("marking", "/progress")}>
          {(r) => (
            <Table
              rows={r}
              columns={[
                ["version", "Key version"],
                ["scored", "Scored sheets"],
              ]}
            />
          )}
        </Read>
      </Panel>
    </div>
  );
}
function Review({ api, refresh, bump }) {
  const [after, setAfter] = useState("");
  return (
    <>
      <Panel title="Flagged sheets">
        <Read
          key={after}
          refresh={refresh}
          load={() =>
            api("marking", "/review" + (after ? "?after=" + enc(after) : ""))
          }
        >
          {(r) => (
            <>
              <Table
                rows={r}
                columns={[
                  ["id", "Candidate"],
                  ["state", "State"],
                  ["attendance", "Attendance"],
                  ["reason", "Reason"],
                ]}
              />
              {r.length === 1000 && (
                <button className="light" onClick={() => setAfter(r.at(-1).id)}>
                  Next page
                </button>
              )}
            </>
          )}
        </Read>
        {after && (
          <button className="link" onClick={() => setAfter("")}>
            Back to first page
          </button>
        )}
      </Panel>
      <div className="workgrid">
        <Panel>
          <Form
            title="Inspect a sheet"
            button="Download image"
            onSubmit={async (d) => {
              download(
                await api(
                  "marking",
                  "/candidates/" + enc(d.id) + "/sheet.png",
                  "GET",
                  undefined,
                  true,
                ),
                "review-sheet.png",
              );
              return "Sheet downloaded.";
            }}
          >
            {idField("Candidate ID")}
          </Form>
          <Form
            title="Transcribe answers"
            button="Submit transcription"
            onSubmit={async (d) => {
              await api("marking", "/review/" + enc(d.id), "PUT", {
                answers: d.answers.toUpperCase().trim(),
              });
              bump();
              return "Transcription saved.";
            }}
          >
            {idField("Candidate ID")}
            <Field
              label="150 answers (A–D or - for blank)"
              name="answers"
              area
              minLength={150}
              maxLength={150}
            />
          </Form>
        </Panel>
        <Panel>
          <Form
            title="Replace a corrupt scan"
            button="Upload replacement"
            onSubmit={async (d) => {
              const p = "/uploads/" + enc(d.id),
                old = await api("marking", p);
              if (old.state !== "corrupt")
                throw Error("This sheet is not marked corrupt.");
              await api("marking", "/review/" + enc(d.id) + "/rescan", "PUT", {
                previousHash: old.hash,
                data: encodeBytes(await readFileBytes(d.image)),
              });
              bump();
              return "Replacement accepted.";
            }}
          >
            {idField("Candidate ID")}
            <Field
              label="Corrected PNG scan"
              type="file"
              accept="image/png"
              name="image"
            />
          </Form>
        </Panel>
      </div>
    </>
  );
}
function Upload({ api }) {
  return (
    <Panel>
      <Form
        title="Upload or resume a sheet"
        description="To resume, select the same file and use the original batch and candidate IDs."
        button="Upload sheet"
        onSubmit={async (d) => {
          const bytes = await readFileBytes(d.file),
            hash = Array.from(
              new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
              (x) => x.toString(16).padStart(2, "0"),
            ).join("");
          const parts = Math.ceil(bytes.length / 65536),
            p = "/uploads/" + enc(d.id);
          await api("marking", "/batches/" + enc(d.batch), "PUT", {
            sheets: [{ id: d.id, hash, parts }],
          });
          const { received } = await api("marking", p);
          for (let i = 0; i < parts; i++)
            if (!received.includes(i))
              await api("marking", p + "/parts/" + i, "PUT", {
                data: encodeBytes(bytes.subarray(i * 65536, (i + 1) * 65536)),
              });
          return "All " + parts + " parts received. Scan processing is queued.";
        }}
      >
        <div className="pair">
          {idField("Batch ID", "batch")}
          {idField("Candidate ID")}
        </div>
        <Field
          label="Sheet image (PNG)"
          type="file"
          accept="image/png"
          name="file"
        />
      </Form>
    </Panel>
  );
}
export function Staff({ session }) {
  const [exam, setExam] = useState(session.exam),
    [area, setArea] = useState(areas[session.role][0]),
    [revision, setRev] = useState(0),
    [cursor, setCursor] = useState(""),
    [issued, setIssued] = useState("");
  const api = examApi(session, exam),
    bump = () => setRev((x) => x + 1);
  const action = async (s, p, m, b, msg) => {
    await api(s, p, m, b);
    bump();
    return msg;
  };
  return (
    <>
      {session.role !== "department" && (
        <div className="exam-switch">
          <Form
            button="Switch exam"
            onSubmit={(d) => {
              setExam(d.exam.trim());
              setCursor("");
              setIssued("");
              bump();
              return "";
            }}
          >
            <Field label="Working exam" name="exam" defaultValue={exam} />
          </Form>
        </div>
      )}
      <div className="toolbar">
        <div className="tabs">
          {areas[session.role].map((a) => (
            <button
              key={a}
              className={a === area ? "active" : ""}
              onClick={() => setArea(a)}
            >
              {a}
            </button>
          ))}
        </div>
        <button className="light" onClick={bump}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
      <div key={area + exam}>
        {area === "Exam setup" && (
          <div className="workgrid">
            <Panel>
              <Form
                title={"Open exam · " + exam}
                description="Create this exam and accept individual applications."
                button="Open registration"
                onSubmit={() =>
                  action(
                    "registry",
                    "",
                    "PUT",
                    {},
                    "Exam ready for applications.",
                  )
                }
              />
              <Form
                title="Approve a fee waiver"
                button="Approve waiver"
                onSubmit={(d) =>
                  action(
                    "registry",
                    "/candidates/" + enc(d.id) + "/waiver",
                    "PUT",
                    {},
                    "Fee waiver approved.",
                  )
                }
              >
                {idField("Candidate ID")}
              </Form>
            </Panel>
            <Panel>
              <Form
                title="Close registration"
                description="Closing registration freezes the eligible roster for allocation. Enter the exam ID to confirm."
                button="Close registration"
                onSubmit={(d) => {
                  if (d.confirm !== exam)
                    throw Error("Exam ID does not match.");
                  return action(
                    "registry",
                    "/close",
                    "POST",
                    {},
                    "Registration closed.",
                  );
                }}
              >
                {idField("Confirm exam ID", "confirm")}
              </Form>
            </Panel>
          </div>
        )}
        {area === "Seats" && (
          <>
            <div className="workgrid">
              <Panel>
                <Form
                  title="Configure a centre"
                  button="Save centre"
                  onSubmit={(d) =>
                    action(
                      "seating",
                      "/centres",
                      "PUT",
                      {
                        centres: [
                          {
                            id: d.id,
                            district: d.district,
                            shift: +d.shift,
                            capacity: +d.capacity,
                            ground: +d.ground,
                            scribe: +d.scribe,
                          },
                        ],
                      },
                      "Centre saved.",
                    )
                  }
                >
                  <div className="pair">
                    {idField("Centre ID")}
                    {idField("District", "district")}
                  </div>
                  <Field label="Shift" options={shiftOptions} name="shift" />
                  <div className="triple">
                    {["capacity", "ground", "scribe"].map((k, i) => (
                      <Field
                        key={k}
                        label={["Seats", "Ground floor", "Scribe seats"][i]}
                        name={k}
                        type="number"
                        min={i === 0 ? 1 : 0}
                        max="1200"
                      />
                    ))}
                  </div>
                </Form>
              </Panel>
              <Panel>
                <Form
                  title="Run allocation"
                  description="Assign eligible candidates from the closed roster."
                  button="Queue allocation"
                  onSubmit={() =>
                    action(
                      "seating",
                      "/allocate",
                      "POST",
                      {},
                      "Allocation queued.",
                    )
                  }
                />
                <Form
                  title="Cancel a centre"
                  description="Reallocate candidates from the specified centre."
                  button="Cancel centre and reallocate"
                  onSubmit={(d) =>
                    action(
                      "seating",
                      "/centres/" + enc(d.id) + "/cancel",
                      "POST",
                      {},
                      "Reallocation queued.",
                    )
                  }
                >
                  {idField("Centre ID to cancel")}
                </Form>
              </Panel>
            </div>
            <Panel title="Seat assignments">
              <Read
                key={cursor}
                refresh={revision}
                load={() => api("seating", "/seats?after=" + enc(cursor))}
              >
                {(r) => (
                  <>
                    <Table
                      rows={r}
                      columns={[
                        ["id", "Candidate"],
                        ["centre", "Centre"],
                        ["shift", "Shift"],
                        ["seat", "Seat"],
                      ]}
                    />
                    {r.length === 1000 && (
                      <button
                        className="light"
                        onClick={() => setCursor(r.at(-1).id)}
                      >
                        Next page
                      </button>
                    )}
                  </>
                )}
              </Read>
              {cursor && (
                <button className="link" onClick={() => setCursor("")}>
                  First page
                </button>
              )}
            </Panel>
          </>
        )}
        {area === "Departments" && (
          <Panel>
            <Form
              title="Issue a department credential"
              description="The recipient can use this token to view selections for this exam."
              button="Issue token"
              onSubmit={async (d) => {
                setIssued(
                  (
                    await api(
                      "registry",
                      "/departments/" + enc(d.dept) + "/token",
                      "POST",
                      {},
                    )
                  ).token,
                );
                return "Token issued.";
              }}
            >
              {idField("Department ID", "dept")}
            </Form>
            {issued && (
              <Field label="Issued credential" readOnly value={issued} />
            )}
          </Panel>
        )}
        {area === "Publication" && (
          <Panel>
            <Form
              title="Schedule a result revision"
              description="Use the latest final key. For a correction, enter a new revision and explain the change."
              button="Schedule publication"
              onSubmit={(d) => {
                let shifts = {};
                if (d.override?.trim()) {
                  shifts = JSON.parse(d.override);
                }
                const posts = d.posts.trim()
                  ? d.posts
                      .trim()
                      .split(/\r?\n/)
                      .map((line) => {
                        const [department, n] = line.trim().split(/\s*,\s*/);
                        if (!department || !Number.isInteger(+n) || +n < 1)
                          throw Error("Use department ID, seats on each line.");
                        return { department, seats: +n };
                      })
                  : [];
                return action(
                  "marking",
                  "/releases",
                  "POST",
                  {
                    revision: +d.revision,
                    version: +d.version,
                    opens: new Date(d.opens).toISOString(),
                    reason: d.reason,
                    posts,
                    shifts,
                  },
                  "Publication queued.",
                );
              }}
            >
              <div className="pair">
                <Field label="Revision" name="revision" type="number" min="1" />
                <Field
                  label="Final key version"
                  name="version"
                  type="number"
                  min="1"
                />
              </div>
              <Field
                label="Opening time (your local time)"
                name="opens"
                type="datetime-local"
              />
              <Field label="Reason" name="reason" />
              <Field
                label="Department ID, seats (one per line)"
                name="posts"
                required={false}
                area
              />
              <Field
                label="Optional shift corrections (JSON)"
                name="override"
                required={false}
                placeholder={'{"1":{"mean":42,"sd":6}}'}
                area
              />
            </Form>
          </Panel>
        )}
        {area === "Scoring" && (
          <Scoring api={api} bump={bump} refresh={revision} />
        )}
        {area === "Attendance" && (
          <Panel>
            <Form
              title="Record attendance"
              description="Use a higher sequence number when correcting a previous entry."
              button="Save attendance"
              onSubmit={(d) =>
                action(
                  "marking",
                  "/attendance/" + enc(d.id),
                  "PUT",
                  { seq: +d.seq, status: d.status },
                  "Attendance recorded.",
                )
              }
            >
              {idField("Candidate ID")}
              <div className="pair">
                <Field
                  label="Attendance"
                  name="status"
                  options={[
                    ["present", "Present"],
                    ["absent", "Absent"],
                  ]}
                />
                <Field
                  label="Sequence"
                  name="seq"
                  type="number"
                  min="0"
                  defaultValue="1"
                />
              </div>
            </Form>
          </Panel>
        )}
        {area === "Upload sheets" && <Upload api={api} />}
        {area === "Review queue" && (
          <Review api={api} refresh={revision} bump={bump} />
        )}
        {area === "Objections" && (
          <Objections api={api} path="/objections" refresh={revision} />
        )}
        {area === "Objections" && (
          <Panel>
            <Form
              title="Decide a paid objection"
              button="Record decision"
              description="An upheld objection queues the ₹100 refund."
              onSubmit={(d) =>
                action(
                  "registry",
                  "/objections/" + enc(d.ref) + "/decide",
                  "POST",
                  { upheld: d.decision === "upheld" },
                  "Decision recorded.",
                )
              }
            >
              <Field label="Objection reference" name="ref" maxLength={180}/>
              <Field
                label="Decision"
                name="decision"
                options={[
                  ["upheld", "Uphold"],
                  ["rejected", "Reject"],
                ]}
              />
            </Form>
          </Panel>
        )}
        {area === "Selections" && (
          <Panel title={"Selected candidates · " + session.dept}>
            <Read
              refresh={revision}
              load={() => api("results", "/departments/" + enc(session.dept))}
              empty="No candidates are selected for this department in the current release."
            >
              {(r) => (
                <Table
                  rows={r}
                  columns={[
                    ["id", "Candidate"],
                    ["rank", "Rank"],
                    ["token", "Selection token"],
                  ]}
                />
              )}
            </Read>
          </Panel>
        )}
      </div>
    </>
  );
}
