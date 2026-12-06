import React from "react";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  FilePenLine,
  Ticket,
  ChartNoAxesColumnIncreasing,
  ScanLine,
  Landmark,
  ScanText,
  ListChecks,
  PanelsTopLeft,
  GraduationCap,
  Layers,
} from "lucide-react";
const services = [
  [
    FilePenLine,
    "Apply for an exam",
    "Register your details and district preferences.",
    "register",
    "lavender",
  ],
  [
    Ticket,
    "Admit card",
    "Check card status and download your PDF.",
    "card",
    "peach",
  ],
  [
    ChartNoAxesColumnIncreasing,
    "Results & marks",
    "See your rank, scores and revision history.",
    "results",
    "mint",
  ],
  [
    ScanLine,
    "Verify a card",
    "Check an admit card’s validity using its QR token.",
    "verify",
    "blue",
  ],
];
export const staff = [
  [PanelsTopLeft, "admin", "Administration", "Exam setup & allocation"],
  [ScanText, "hub", "Scanning hub", "Attendance & uploads"],
  [ListChecks, "reviewer", "Review desk", "Answer keys & objections"],
  [Landmark, "department", "Departments", "Selection lists"],
];
export function Brand() {
  return (
    <span className="brand">
      <span className="brandicon">
        <Layers strokeWidth={2.4} size={23} />
      </span>
      Pariksha<span>Hub</span>
    </span>
  );
}
function TicketArt() {
  return (
    <div className="art" aria-hidden="true">
      <div className="rings" />
      <div className="ghost-ticket" />
      <div className="ticket">
        <div className="ticket-main">
          <div className="ticket-top">
            <GraduationCap size={21} />
            <span>PARIKSHAHUB</span>
          </div>
          <div className="ticket-title">Admit Card</div>
          <div className="ticket-rule" />
          <div className="ticket-meta">
            <div>
              EXAMINATION
              <br />
              <b>Recruitment</b>
            </div>
            <div>
              ADMISSION
              <br />
              <b>Candidate</b>
            </div>
          </div>
        </div>
        <div className="stub">
          <div className="barcode" />
          <span>EXAM PASS</span>
        </div>
      </div>
    </div>
  );
}
export function Home({ open, session }) {
  return (
    <>
      <div className="breadcrumb">
        <BookOpen size={14} /> Workspace <span>/</span> Portal overview
      </div>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">
            <i /> EXAMINATION SERVICES
          </span>
          <h1>
            Recruitment
            <br />
            <em>portal.</em>
          </h1>
          <p>
            Your application, admit card and examination results in one place.
          </p>
          <button
            className="primary"
            onClick={() =>
              open(session?.role === "candidate" ? "card" : "candidate")
            }
          >
            {session?.role === "candidate"
              ? "Open my workspace"
              : "Candidate workspace"}
            <ArrowRight size={17} />
          </button>
        </div>
        <TicketArt />
      </section>
      <section className="services">
        <div className="section-head">
          <h2>Candidate services</h2>
          <span>SELF SERVICE</span>
        </div>
        <div className="service-grid">
          {services.map(([Icon, title, desc, page, color]) => (
            <button key={page} className="service" onClick={() => open(page)}>
              <div className="service-top">
                <span className={"tile-icon " + color}>
                  <Icon size={22} />
                </span>
                <ArrowUpRight size={17} />
              </div>
              <h3>{title}</h3>
              <p>{desc}</p>
            </button>
          ))}
        </div>
      </section>
      <section className="staff">
        <div className="section-head">
          <h2>Staff workspaces</h2>
          <span>ROLE-BASED ACCESS</span>
        </div>
        <div className="staff-grid">
          {staff.map(([Icon, role, title, descr]) => (
            <button key={role} onClick={() => open(role)}>
              <Icon size={21} />
              <span>
                <strong>{title}</strong>
                <small>{descr}</small>
              </span>
              <ArrowRight size={16} />
            </button>
          ))}
        </div>
      </section>
    </>
  );
}
