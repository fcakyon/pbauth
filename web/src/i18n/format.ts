import { Fragment, createElement, type ReactNode } from "react";

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

/** formatMessage interpolates `{key}` placeholders in a localized message template. */
export function formatMessage(template: string, values?: Record<string, string | number>): string {
  if (!values) return template;
  return template.replace(PLACEHOLDER_RE, (match, key: string) => {
    const val = values[key];
    return val === undefined ? match : String(val);
  });
}

/** renderRichMessage interpolates `{key}` placeholders with React nodes while preserving natural word order. */
export function renderRichMessage(template: string, values: Record<string, ReactNode>): ReactNode {
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const index = match.index ?? 0;
    const key = match[1];
    if (index > lastIndex) {
      parts.push(template.slice(lastIndex, index));
    }
    if (key in values) {
      parts.push(createElement(Fragment, { key: `${key}-${index}` }, values[key]));
    } else {
      parts.push(match[0]);
    }
    lastIndex = index + match[0].length;
  }
  if (lastIndex < template.length) {
    parts.push(template.slice(lastIndex));
  }
  return parts;
}
