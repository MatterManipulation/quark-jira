// A Jira document drawn as Jira draws it: headings, lists, code, quotes,
// panels, tables, mentions, links, dates, statuses, tasks and the images an
// issue's attachments hold, in Matter's fonts and colours. A kind this quark
// doesn't know draws its content.
import { useRead } from "@matter/sdk/window";
import { type ReactNode, useState } from "react";
import { type AdfMark, type AdfNode, attr } from "../../src/adf/adf.ts";
import { issuesService } from "../../src/service.ts";

export interface Drawing {
  /** The issue whose attachments the images are. */
  readonly issue: string;
  readonly images: readonly { readonly id: string; readonly name: string }[];
  readonly openLink: (url: string) => void;
}

/** An image from the issue's attachments, read through the quark (it needs
 * the person's token); a file this issue doesn't hold shows its name. */
function Attached({ name, drawing }: { name: string; drawing: Drawing }) {
  const image = drawing.images.find((each) => each.name === name);
  const read = useRead(
    issuesService.image,
    image === undefined ? undefined : { key: drawing.issue, id: image.id },
  );
  if (image === undefined || read.kind === "failed")
    return <span className="jira-doc-file">{name}</span>;
  if (read.kind !== "ready")
    return <span className="jira-doc-image-wait" role="img" aria-label={`Loading ${name}`} />;
  return (
    <img
      className="jira-doc-image"
      src={`data:${read.value.mimeType};base64,${read.value.data}`}
      alt={name}
    />
  );
}

/** A mark around what it marks. */
const wrapped = (inner: ReactNode, mark: AdfMark, drawing: Drawing): ReactNode => {
  switch (mark.type) {
    case "strong":
      return <strong>{inner}</strong>;
    case "em":
      return <em>{inner}</em>;
    case "code":
      return <code>{inner}</code>;
    case "strike":
      return <s>{inner}</s>;
    case "underline":
      return <u>{inner}</u>;
    case "subsup":
      return attr(mark, "type") === "sup" ? <sup>{inner}</sup> : <sub>{inner}</sub>;
    case "link": {
      const href = attr(mark, "href");
      return href === undefined ? (
        inner
      ) : (
        <Link href={href} drawing={drawing}>
          {inner}
        </Link>
      );
    }
    default:
      return inner;
  }
};

/** An image from the web: unseen while it loads, so no broken mark ever
 * shows; its name, quietly, where it can't be read. */
function External({ url, name }: { url: string; name: string }) {
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");
  if (state === "failed") return <span className="jira-doc-file">{name}</span>;
  return (
    <img
      className="jira-doc-image"
      data-loading={state === "loading" || undefined}
      src={url}
      alt=""
      onLoad={() => setState("shown")}
      onError={() => setState("failed")}
    />
  );
}

const marked = (text: string, marks: readonly AdfMark[], drawing: Drawing): ReactNode => {
  let out: ReactNode = text;
  for (const mark of marks) out = wrapped(out, mark, drawing);
  return out;
};

function Link({
  href,
  drawing,
  children,
}: {
  href: string;
  drawing: Drawing;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        drawing.openLink(href);
      }}
    >
      {children}
    </a>
  );
}

const dateWords = (node: AdfNode) => {
  const at = Number(attr(node, "timestamp"));
  return Number.isFinite(at)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(at)
    : "";
};

const nodes = (list: readonly AdfNode[], drawing: Drawing) =>
  // A document's nodes have no ids: their place is what tells them apart.
  // biome-ignore lint/suspicious/noArrayIndexKey: a document is drawn whole, in its order.
  list.map((node, at) => <Node key={at} node={node} drawing={drawing} />);

function Node({ node, drawing }: { node: AdfNode; drawing: Drawing }): ReactNode {
  const inner = () => nodes(node.content, drawing);
  switch (node.type) {
    case "doc":
      return <>{inner()}</>;
    case "text":
      return marked(node.text ?? "", node.marks, drawing);
    case "paragraph":
      return <p>{inner()}</p>;
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(attr(node, "level") ?? 1)) + 1);
      const Tag = `h${level}` as "h2";
      return <Tag>{inner()}</Tag>;
    }
    case "hardBreak":
      return <br />;
    case "bulletList":
      return <ul>{inner()}</ul>;
    case "orderedList":
      return <ol start={Number(attr(node, "order") ?? 1)}>{inner()}</ol>;
    case "listItem":
      return <li>{inner()}</li>;
    case "codeBlock":
      return (
        <pre>
          <code>{node.content.map((each) => each.text ?? "").join("")}</code>
        </pre>
      );
    case "blockquote":
      return <blockquote>{inner()}</blockquote>;
    case "panel":
      return (
        <div className="jira-doc-panel" data-kind={attr(node, "panelType") ?? "info"}>
          {inner()}
        </div>
      );
    case "rule":
      return <hr />;
    case "table":
      return (
        <div className="jira-doc-table">
          <table>
            <tbody>{inner()}</tbody>
          </table>
        </div>
      );
    case "tableRow":
      return <tr>{inner()}</tr>;
    case "tableHeader":
      return <th>{inner()}</th>;
    case "tableCell":
      return <td>{inner()}</td>;
    case "mention":
      return <span className="jira-doc-mention">{attr(node, "text") ?? "@someone"}</span>;
    case "emoji":
      return <>{attr(node, "text") ?? attr(node, "shortName") ?? ""}</>;
    case "inlineCard":
    case "blockCard":
    case "embedCard": {
      const url = attr(node, "url");
      if (url === undefined) return null;
      const link = (
        <Link href={url} drawing={drawing}>
          {url}
        </Link>
      );
      return node.type === "inlineCard" ? link : <p>{link}</p>;
    }
    case "date":
      return <time className="jira-doc-date">{dateWords(node)}</time>;
    case "status":
      return <span className="jira-doc-lozenge">{attr(node, "text") ?? ""}</span>;
    case "mediaSingle":
    case "mediaGroup":
      return <div className="jira-doc-media">{inner()}</div>;
    case "media":
    case "mediaInline": {
      const name = attr(node, "alt") ?? "image";
      const url = attr(node, "url");
      if (attr(node, "type") === "external" && url !== undefined)
        return <External url={url} name={name} />;
      return <Attached name={name} drawing={drawing} />;
    }
    case "taskList":
      return <ul className="jira-doc-tasks">{inner()}</ul>;
    case "taskItem":
      return (
        <li data-done={attr(node, "state") === "DONE" || undefined}>
          <span className="jira-doc-box" aria-hidden="true" />
          <span>{inner()}</span>
        </li>
      );
    case "decisionList":
      return <ul className="jira-doc-decisions">{inner()}</ul>;
    case "decisionItem":
      return <li>{inner()}</li>;
    case "expand":
    case "nestedExpand":
      return (
        <details className="jira-doc-expand">
          <summary>{attr(node, "title") || "Details"}</summary>
          {inner()}
        </details>
      );
    case "layoutSection":
      return <div className="jira-doc-layout">{inner()}</div>;
    default:
      return node.text !== undefined ? node.text : inner();
  }
}

export function Adf({ doc, drawing }: { doc: AdfNode; drawing: Drawing }) {
  return <div className="jira-doc">{nodes(doc.content, drawing)}</div>;
}
