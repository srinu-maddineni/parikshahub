import React, { useEffect, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  LoaderCircle,
} from "lucide-react";

export const roles = {
  candidate: "Candidate",
  admin: "Administrator",
  hub: "Scanning hub",
  reviewer: "Reviewer",
  department: "Department",
};
export const enc = encodeURIComponent;
export async function request(
  service,
  path,
  { token, method = "GET", body, binary = false } = {},
) {
  const response = await fetch("/api/" + service + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const err = new Error(
      data.error || "Request failed (" + response.status + ").",
    );
    err.status = response.status;
    throw err;
  }
  if (binary) return response.blob();
  if (response.status === 204) return null;
  return response.headers.get("content-type")?.includes("application/json")
    ? response.json()
    : response.text();
}
export function examApi(session, exam) {
  return (service, path, method = "GET", body, binary = false) =>
    request(service, "/exams/" + enc(exam) + path, {
      token: session.token,
      method,
      body,
      binary,
    });
}
export function go(page) {
  window.location.hash = page;
}
export function Field({ label, options, area = false, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      {options ? (
        <select aria-label={label} required {...props}>
          {options.map((v) => (
            <option key={v[0]} value={v[0]}>
              {v[1]}
            </option>
          ))}
        </select>
      ) : area ? (
        <textarea required rows={3} {...props} />
      ) : (
        <input required {...props} />
      )}
    </label>
  );
}
export function Notice({ error, children }) {
  const Icon = error ? AlertCircle : CheckCircle2;
  return (
    <div
      className={"notice " + (error ? "error" : "")}
      role={error ? "alert" : "status"}
    >
      <Icon size={17} />
      <span>{children}</span>
    </div>
  );
}
export function Form({
  children,
  onSubmit,
  button = "Save",
  title,
  description,
}) {
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false),
    [message, setMessage] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setMessage("");
    try {
      const result = await onSubmit(data);
      setFailed(false);
      setMessage(result || "");
    } catch (err) {
      setFailed(true);
      setMessage(err.message || "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="form">
      {title && <h3>{title}</h3>}
      {description && <p>{description}</p>}
      {children}
      <button className="primary" disabled={busy}>
        {busy ? <LoaderCircle className="spin" size={16} /> : null}
        {busy ? "Working…" : button}
        {!busy && <ArrowRight size={16} />}
      </button>
      {message && <Notice error={failed}>{message}</Notice>}
    </form>
  );
}
export function Panel({ title, children }) {
  return (
    <section className="panel">
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}
export function Read({
  load,
  refresh = 0,
  children,
  empty = "No records yet.",
}) {
  const [state, setState] = useState({ busy: true });
  useEffect(() => {
    let active = true;
    setState({ busy: true });
    Promise.resolve()
      .then(load)
      .then((data) => {
        if (active) setState({ data });
      })
      .catch((error) => {
        if (active) setState({ error });
      });
    return () => {
      active = false;
    };
  }, [refresh]);
  if (state.busy) return <p role="status">Loading…</p>;
  if (state.error) return <Notice error>{state.error.message}</Notice>;
  if (state.data == null || (Array.isArray(state.data) && !state.data.length))
    return <p>{empty}</p>;
  return children(state.data);
}
export function Table({ columns, rows }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {columns.map(([k, label]) => (
              <th key={k}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map(([k]) => (
                <td key={k}>{String(row[k] ?? "—")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export async function fileData(file, limit = 1048576) {
  if (!file?.size || file.size > limit)
    throw Error("Choose a file under " + Math.ceil(limit / 1024) + " KB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, base64: encodeBytes(bytes) };
}
export function encodeBytes(bytes) {
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
}
export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
