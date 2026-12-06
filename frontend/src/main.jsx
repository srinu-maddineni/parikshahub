import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  Landmark,
  LogIn,
  LogOut,
  ChevronRight,
} from "lucide-react";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/ibm-plex-mono/500.css";
import { Brand, Home } from "./home";
import { Candidate } from "./candidate";
import { Staff } from "./staff";
import { enc, go, Field, Form, Panel, request, roles } from "./shared";
import "./styles.css";
const candidatePages = ["candidate", "card", "results", "fees", "objections"];
const publicPages = ["home", "verify", "register", "login"];
const titleFor = {
  card: "Admit card",
  results: "Results & marks",
  fees: "Application fee",
  objections: "Answer key objections",
  verify: "Verify a credential",
  register: "Apply for an exam",
  login: "Sign in",
  ...roles,
  candidate: "Candidate workspace",
};
function Login({ role, setRole, finish }) {
  const [demo, setDemo] = useState(true);
  return (
    <Panel>
      <Form
        key={role + demo}
        title={roles[role] + " sign in"}
        onSubmit={async (d) => {
          const own = role === "candidate" && !demo;
          const body = own
            ? { role, exam: d.exam, id: d.id, password: d.password }
            : { role, password: demo ? "demo-" + role : d.password };
          const { token } = await request("registry", "/login", {
            method: "POST",
            body,
          });
          finish({
            role,
            exam: own ? d.exam : d.exam || "demo",
            id: own ? d.id : role === "candidate" ? "demo-001" : "",
            dept: "demo-dept",
            token,
          });
        }}
        button={demo ? "Enter demo workspace" : "Sign in"}
      >
        <Field
          label="Workspace"
          name="role"
          options={Object.entries(roles)}
          value={role}
          onChange={(e) => setRole(e.target.value)}
        />
        <div className="switch">
          <button
            type="button"
            aria-pressed={demo}
            onClick={() => setDemo(true)}
          >
            Demo access
          </button>
          <button
            type="button"
            aria-pressed={!demo}
            onClick={() => setDemo(false)}
          >
            My account
          </button>
        </div>
        {demo ? (
          <p className="hint">
            Open the seeded recruitment exam as {roles[role].toLowerCase()}.
          </p>
        ) : (
          <>
            <Field
              label="Exam ID"
              name="exam"
              defaultValue={role === "candidate" ? "recruitment" : "demo"}
            />
            {role === "candidate" && (
              <Field label="Candidate ID" name="id" autoComplete="username" />
            )}
            <Field
              label="Password"
              name="password"
              type="password"
              autoComplete="current-password"
            />
          </>
        )}
      </Form>
      {role === "candidate" && (
        <button className="link" onClick={() => go("register")}>
          Create a candidate account <ArrowRight size={15} />
        </button>
      )}
      {role === "department" && !demo && (
        <Form
          title="Department credential"
          button="Open selection list"
          onSubmit={async (d) => {
            await request(
              "results",
              "/exams/" + enc(d.exam) + "/departments/" + enc(d.dept),
              { token: d.credential },
            );
            finish({
              role,
              exam: d.exam,
              dept: d.dept,
              token: d.credential,
              id: "",
            });
          }}
        >
          <Field label="Exam ID" name="exam" />
          <Field label="Department ID" name="dept" />
          <Field label="Issued token" name="credential" type="password" />
        </Form>
      )}
    </Panel>
  );
}
function Register({ finish }) {
  return (
    <Panel>
      <Form
        title="Candidate registration"
        description="Create an account for an open exam. Your preferences are considered in the order you enter them."
        button="Register and open workspace"
        onSubmit={async (d) => {
          const preferences = [d.first, d.second, d.third].map((x) => x.trim());
          if (new Set(preferences).size !== 3)
            throw Error("Enter three different districts.");
          const { token } = await request(
            "registry",
            "/exams/" + enc(d.exam) + "/register",
            {
              method: "POST",
              body: {
                id: d.id,
                dob: d.dob,
                preferences,
                need: d.need,
                password: d.password,
              },
            },
          );
          finish({ role: "candidate", id: d.id, exam: d.exam, token });
        }}
      >
        <div className="pair">
          <Field label="Exam ID" name="exam" defaultValue="recruitment" />
          <Field
            label="Candidate ID"
            name="id"
            pattern="[A-Za-z0-9_\-]{1,64}"
          />
        </div>
        <div className="pair">
          <Field label="Date of birth" name="dob" type="date" />
          <Field
            label="Accessibility"
            name="need"
            options={[
              ["standard", "Standard seat"],
              ["ground", "Ground-floor seat"],
              ["scribe", "Scribe required"],
            ]}
          />
        </div>
        <div className="triple">
          {["first", "second", "third"].map((v, i) => (
            <Field
              key={v}
              label={"District preference " + (i + 1)}
              name={v}
              placeholder={"District ID"}
              pattern="[A-Za-z0-9_\-]{1,64}"
            />
          ))}
        </div>
        <Field
          label="Password (12–128 characters)"
          name="password"
          type="password"
          minLength={12}
          maxLength={128}
          autoComplete="new-password"
        />
      </Form>
    </Panel>
  );
}
function Verify() {
  const [type, setType] = useState("card");
  return (
    <Panel>
      <Form
        title="Public verification"
        description="Enter the token printed on the credential or paste its verification link."
        button="Check validity"
        onSubmit={async (d) => {
          const token = d.token
            .trim()
            .split(/[?#]/)[0]
            .split("/")
            .filter(Boolean)
            .at(-1);
          const r = await request(
            type === "card" ? "seating" : "results",
            type === "card"
              ? "/qr/" + enc(token)
              : "/exams/" + enc(d.exam) + "/selections/" + enc(token),
          );
          if (!r.valid)
            throw Error("This credential is invalid or has been replaced.");
          return "Verified. This credential is currently valid.";
        }}
      >
        <Field
          label="Credential"
          options={[
            ["card", "Admit card"],
            ["selection", "Department selection"],
          ]}
          value={type}
          onChange={(e) => setType(e.target.value)}
        />
        {type === "selection" && (
          <Field label="Exam ID" name="exam" defaultValue="demo" />
        )}
        <Field label="Token or verification link" name="token" />
      </Form>
    </Panel>
  );
}
function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem("pariksha-session"));
  } catch {
    return null;
  }
}
function App() {
  const [page, setPage] = useState(() => location.hash.slice(1) || "home"),
    [session, setSession] = useState(readSession),
    [role, setRole] = useState("candidate"),
    [target, setTarget] = useState("candidate");
  useEffect(() => {
    const sync = () => {
      setPage(location.hash.slice(1) || "home");
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const needed = candidatePages.includes(page)
    ? "candidate"
    : Object.hasOwn(roles, page)
      ? page
      : null;
  const guarded = needed && session?.role !== needed;
  const current = guarded
    ? "login"
    : needed || publicPages.includes(page)
      ? page
      : "home";
  useEffect(() => {
    if (guarded) {
      setRole(needed);
      setTarget(page);
    }
  }, [guarded, needed, page]);
  function open(p) {
    const required = candidatePages.includes(p)
      ? "candidate"
      : Object.hasOwn(roles, p)
        ? p
        : null;
    if (required && session?.role !== required) {
      setTarget(p);
      setRole(required);
      go("login");
    } else go(p);
  }
  function finish(s) {
    sessionStorage.setItem("pariksha-session", JSON.stringify(s));
    setSession(s);
    go(
      s.role === "candidate"
        ? candidatePages.includes(target)
          ? target
          : "candidate"
        : s.role,
    );
  }
  function logout() {
    sessionStorage.removeItem("pariksha-session");
    setSession(null);
    setPage("home");
    setRole("candidate");
    setTarget("candidate");
    go("home");
  }
  useEffect(() => {
    document.title =
      (current === "home" ? "Portal overview" : titleFor[current]) +
      " · ParikshaHub";
  }, [current]);
  return (
    <>
      <header>
        <div className="boardbar">
          <div>
            <span>
              <Landmark size={14} />
              Saptagiri State Recruitment Board
            </span>
            <span>Examination management system</span>
          </div>
        </div>
        <div className="nav">
          <button
            className="brand-btn"
            onClick={() => go("home")}
            aria-label="ParikshaHub home"
          >
            <Brand />
          </button>
          <nav>
            <button
              className={current === "home" ? "nav-active" : ""}
              onClick={() => go("home")}
            >
              Overview
            </button>
            <button
              className={current === "verify" ? "nav-active" : ""}
              onClick={() => go("verify")}
            >
              Verify credential
            </button>
          </nav>
          {session ? (
            <button className="sign" onClick={logout}>
              <LogOut size={15} />
              Sign out
            </button>
          ) : (
            <button
              className="sign"
              onClick={() => {
                setRole("candidate");
                setTarget("candidate");
                go("login");
              }}
            >
              <LogIn size={15} />
              Sign in
            </button>
          )}
        </div>
      </header>
      <main>
        {current === "home" ? (
          <Home open={open} session={session} />
        ) : (
          <>
            <div className="breadcrumb">
              <button onClick={() => go("home")}>Portal overview</button>
              <ChevronRight size={13} />
              {titleFor[current]}
            </div>
            <div className="page-heading">
              <h1>{titleFor[current]}</h1>
              {session && needed && ["candidate","department"].includes(session.role) && (
                <span className="tag">
                  {session.exam} {session.id && " / " + session.id}
                </span>
              )}
            </div>
            {current === "login" ? (
              <Login role={role} setRole={setRole} finish={finish} />
            ) : current === "register" ? (
              <Register finish={finish} />
            ) : current === "verify" ? (
              <Verify />
            ) : candidatePages.includes(current) ? (
              <Candidate key={session.token} session={session} page={current} />
            ) : (
              <Staff key={session.token} session={session} />
            )}
          </>
        )}
      </main>
      <footer>
        <span>
          <span className="footer-dot" />
          ParikshaHub
        </span>
        <span>Saptagiri State Recruitment Board</span>
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
