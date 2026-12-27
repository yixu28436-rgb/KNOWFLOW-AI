import { XMLParser } from 'fast-xml-parser';

/**
 * Ordered XML helpers for OOXML (DOCX/XLSX data, PPTX).
 *
 * fast-xml-parser's default mode groups sibling elements by tag and loses
 * document order. With `preserveOrder: true` each node is
 * `{ [tagName]: children[], ':@'?: { '@_attr': value }, '#text'?: string }`
 * (or `{ '#text': string }` for text nodes). These helpers keep the original
 * element order, which matters for paragraph numbering and slide shape order.
 */
export type XmlNode = Record<string, unknown>;

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  allowBooleanAttributes: true,
});

export const RESERVED_NODE_KEYS = new Set([':@', '#text']);

export function parseXml(xml: string): XmlNode[] {
  const parsed: unknown = parser.parse(xml);
  return Array.isArray(parsed) ? (parsed as XmlNode[]) : [];
}

/** Element tag name, or null for text/attribute-only nodes. */
export function xmlTag(node: XmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (!RESERVED_NODE_KEYS.has(key)) return key;
  }
  return null;
}

export function xmlChildren(node: XmlNode): XmlNode[] {
  const tag = xmlTag(node);
  if (!tag) return [];
  const value = node[tag];
  return Array.isArray(value) ? (value as XmlNode[]) : [];
}

export function xmlChild(node: XmlNode, tag: string): XmlNode | null {
  for (const child of xmlChildren(node)) {
    if (xmlTag(child) === tag) return child;
  }
  return null;
}

export function xmlChildrenByTag(node: XmlNode, tag: string): XmlNode[] {
  return xmlChildren(node).filter((child) => xmlTag(child) === tag);
}

/** First descendant (depth-first) with the given tag. */
export function xmlFind(node: XmlNode, tag: string): XmlNode | null {
  for (const child of xmlChildren(node)) {
    if (xmlTag(child) === tag) return child;
    const nested = xmlFind(child, tag);
    if (nested) return nested;
  }
  return null;
}

export function xmlFindAll(node: XmlNode, tag: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of xmlChildren(node)) {
    if (xmlTag(child) === tag) out.push(child);
    xmlFindAll(child, tag, out);
  }
  return out;
}

export function xmlAttr(node: XmlNode | null | undefined, name: string): string | undefined {
  if (!node) return undefined;
  const attrs = node[':@'];
  if (!attrs || typeof attrs !== 'object') return undefined;
  const value = (attrs as Record<string, unknown>)[`@_${name}`];
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** Concatenated descendant text nodes. */
export function xmlText(node: XmlNode): string {
  let out = '';
  for (const child of xmlChildren(node)) out += xmlText(child);
  const own = node['#text'];
  if (typeof own === 'string') out += own;
  else if (typeof own === 'number') out += String(own);
  return out;
}

/** Find the root element (first element node in the parsed document). */
export function xmlRoot(nodes: XmlNode[]): XmlNode | null {
  for (const node of nodes) {
    if (xmlTag(node)) return node;
  }
  return null;
}
