import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";

export interface XmlNode {
  ":@"?: Record<string, string>;
  [key: string]: unknown;
}

const options = { preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", trimValues: false };
const parser = new XMLParser({ ...options, parseTagValue: false, parseAttributeValue: false });
const builder = new XMLBuilder({ ...options, suppressEmptyNode: true, suppressBooleanAttributes: false });

export function parseXml(xml: string): XmlNode[] {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error(validation.err.msg);
  return parser.parse(xml) as XmlNode[];
}

export function serializeXml(nodes: XmlNode[]): string {
  return builder.build(nodes) as string;
}

export function tag(node: XmlNode): string {
  return Object.keys(node).find((key) => key !== ":@") ?? "";
}

export function children(node: XmlNode): XmlNode[] {
  return node[tag(node)] as XmlNode[];
}

export function get(node: XmlNode | undefined, ...tags: string[]): XmlNode | undefined {
  return tags.reduce<XmlNode | undefined>((parent, name) => parent && children(parent).find((entry) => tag(entry) === name), node);
}

export function attrs(node: XmlNode | undefined): Record<string, string> {
  return node?.[":@"] ?? {};
}

export function attr(node: XmlNode | undefined, name: string): string | undefined {
  return attrs(node)[name];
}

export function xmlNode(name: string, contents: XmlNode[] = [], attributes?: Record<string, string>): XmlNode {
  return { [name]: contents, ...(attributes && { ":@": attributes }) };
}

export function xmlText(node: XmlNode | undefined): string {
  return (node && children(node).find((entry) => "#text" in entry)?.["#text"] as string | undefined) ?? "";
}

export function setText(node: XmlNode, value: string): void {
  node[tag(node)] = value ? [{ "#text": value }] : [];
}

export function replaceChildren(parent: XmlNode, test: (node: XmlNode) => boolean, items: XmlNode[]): void {
  const content = children(parent);
  const index = content.findIndex(test);
  const next = content.filter((item) => !test(item));
  next.splice(index === -1 ? next.length : index, 0, ...items);
  parent[tag(parent)] = next;
}
