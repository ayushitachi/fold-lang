import type * as t from "@babel/types";
import type { FoldFile, Markup } from "./ast.ts";

export interface PreviewPart {
  kind: "heading" | "text" | "field" | "check" | "button" | "list" | "image" | "component";
  label: string;
}

export interface PreviewArea {
  name: string;
  /** Offset of the tag in the source. */
  start: number;
  parts: PreviewPart[];
}

export interface PreviewComponent {
  name: string;
  layouts: { rows: string[][]; columns: string | null; below: number | null }[];
  areas: PreviewArea[];
}

/** A rough picture of each component: its areas, and what is inside them. */
export function preview(source: string, file: FoldFile): PreviewComponent[] {
  return file.components.map((c) => ({
    name: c.name.text,
    layouts: c.layouts.map((l) => ({ rows: l.rows.map((r) => r.map((cell) => cell.text)), columns: l.columns, below: l.below })),
    areas: c.markup.map((m) => ({ name: m.tag?.text || "content", start: m.start, parts: partsOf(source, m, c.layouts.length > 0) })),
  }));
}

function partsOf(source: string, markup: Markup, isArea: boolean): PreviewPart[] {
  const parts: PreviewPart[] = [];
  const text = (node: t.Node): string => {
    if (node.type === "JSXText") return node.value;
    if (node.type === "JSXExpressionContainer") return short(source.slice(node.expression.start!, node.expression.end!));
    if (node.type === "JSXElement" || node.type === "JSXFragment") return node.children.map(text).join(" ");
    return "";
  };
  const visitExpression = (node: t.Node): void => {
    if (node.type === "JSXElement" || node.type === "JSXFragment") visit(node);
    else if (node.type === "LogicalExpression") visitExpression(node.right);
    else if (node.type === "ConditionalExpression") {
      visitExpression(node.consequent);
      visitExpression(node.alternate);
    } else if (node.type === "ParenthesizedExpression") visitExpression(node.expression);
    else if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.property.type === "Identifier" && node.callee.property.name === "map") {
      parts.push({ kind: "list", label: `list of ${short(source.slice(node.callee.object.start!, node.callee.object.end!))}` });
    }
  };
  const visit = (node: t.Node, root = false): void => {
    if (node.type === "JSXFragment") return node.children.forEach((child) => visit(child));
    if (node.type === "JSXExpressionContainer") return visitExpression(node.expression);
    if (node.type !== "JSXElement") return;
    const { name, attributes } = node.openingElement;
    const tag = source.slice(name.start!, name.end!);
    const attribute = (key: string): string | null => {
      const found = attributes.find((a): a is t.JSXAttribute => a.type === "JSXAttribute" && a.name.name === key);
      if (!found?.value) return null;
      const value = found.value.type === "JSXExpressionContainer" ? found.value.expression : found.value;
      return value.type === "StringLiteral" ? value.value : source.slice(value.start!, value.end!);
    };
    const add = (kind: PreviewPart["kind"], label: string) => parts.push({ kind, label: short(label) || tag });
    if (root) return node.children.forEach((child) => visit(child));
    if (tag === "Each") add("list", `list of ${attribute("of") ?? "items"}`);
    else if (tag === "input" && /^(?:checkbox|radio)$/.test(attribute("type") ?? "")) add("check", attribute("value") ?? attribute("bind") ?? "");
    else if (tag === "input" || tag === "textarea" || tag === "select") add("field", attribute("placeholder") ?? attribute("bind") ?? "");
    else if (tag === "button") add("button", text(node));
    else if (tag === "img") add("image", attribute("alt") ?? "image");
    else if (/^h[1-6]$/.test(tag)) add("heading", text(node));
    else if (/^[A-Z]/.test(tag)) add("component", tag);
    else if (tag === "label") {
      const before = parts.length;
      node.children.forEach((child) => visit(child));
      const words = short(node.children.filter((child) => child.type === "JSXText").map(text).join(" "));
      if (words && parts[before]) parts[before].label = words;
    } else if (node.children.some((child) => child.type === "JSXElement" || child.type === "JSXFragment" || (child.type === "JSXExpressionContainer" && !["Identifier", "MemberExpression", "TemplateLiteral", "StringLiteral", "CallExpression"].includes(child.expression.type)))) {
      node.children.forEach((child) => visit(child));
    } else if (short(text(node))) add("text", text(node));
  };
  if (markup.node) markup.tag ? visit(markup.node, isArea) : visitExpression(markup.node);
  return parts;
}

function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 32 ? `${line.slice(0, 31)}…` : line;
}

/** The preview as HTML. Each area is a button with its source offset in `data-at`. */
export function renderPreview(components: PreviewComponent[]): string {
  return components.map((c) => {
    const button = (area: PreviewArea | undefined, name: string, style: string) =>
      `<button class="area" data-at="${area?.start ?? ""}"${style}><b>${escape(name)}</b><span class="parts">${
        area ? area.parts.map((p) => `<span class="${p.kind}">${escape(p.label)}</span>`).join("") : "no HTML yet"
      }</span></button>`;
    if (!c.layouts.length) {
      return `<h2>${escape(c.name)}</h2><div class="stack">${c.areas.map((a) => button(a, a.name, "")).join("")}</div>`;
    }
    return c.layouts.map((l) => {
      const names = [...new Set(l.rows.flat())].filter((name) => name !== ".");
      // Wide fixed columns are cut down so that the picture fits the panel.
      const columns = (l.columns ?? `repeat(${l.rows[0]?.length ?? 1}, minmax(0, 1fr))`).replace(/(\d+)px/g, (_, n: string) => `${Math.min(Number(n), 320)}px`);
      const areas = l.rows.map((row) => `'${row.join(" ")}'`).join(" ");
      const title = l.below === null ? "" : ` <small>below ${l.below}px</small>`;
      const cells = names.map((name) => button(c.areas.find((a) => a.name === name), name, ` style="grid-area:${escape(name)}"`));
      return `<h2>${escape(c.name)}${title}</h2><div class="grid" style="grid-template-columns:${escape(columns)};grid-template-areas:${escape(areas)}">${cells.join("")}</div>`;
    }).join("");
  }).join("");
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
