import React, { useState } from "react";
import { Panel, Read, Table, enc } from "./shared";
export function Objections({ api, path, refresh }) {
  const [after, setAfter] = useState("");
  return (
    <Panel title="Filed objections">
      <Read
        key={after}
        refresh={refresh}
        load={() => api("registry", path + "?after=" + enc(after))}
        empty="No objections on this page."
      >
        {(rows) => (
          <>
            <Table
              columns={[
                ["ref", "Reference"],
                ["question", "Question"],
                ["shift", "Shift"],
                ["reason", "Reason"],
                ["payment", "Payment"],
                ["status", "Decision"],
              ]}
              rows={rows.map((row) => ({
                ...row,
                payment: row.refunded
                  ? "Refunded"
                  : row.paid
                    ? "Paid"
                    : "Pending",
                status: row.decision ?? "Awaiting review",
              }))}
            />
            {rows.length === 100 && (
              <button
                className="light"
                onClick={() => setAfter(rows.at(-1).ref)}
              >
                Next page
              </button>
            )}
          </>
        )}
      </Read>
      {after && (
        <button className="link" onClick={() => setAfter("")}>
          First page
        </button>
      )}
    </Panel>
  );
}
