/*
 *  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
 *   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 */

/**
 * Laufzeit für Manifest-Komponenten (siehe docs/vibe-coder/ARCHITECTURE.md, ADR-6).
 * Generierte Factory-Einträge beschreiben eine Komponente über einen Descriptor;
 * diese Datei lädt die CPT-Daten (inkl. Kinder und InnerBlocks-Inhalt) und
 * übergibt sie an den Mapper der Komponente.
 */
import type { CSSProperties, ComponentType, ReactNode } from "react";
import type { DocumentNode } from "graphql";
import { print } from "graphql/language/printer";
import { fetchGraphQL } from "@/utils/fetchGraphQL";
import { parseStyleString, prepareHtmlContent } from "@/utils/ParsingHelper";
import { parseHtmlWithComponents } from "@/utils/ComponentFactory";
import { cn } from "@/lib/utils";
import type { GeneralAttributes } from "@/types/GraphQL API";

/** Beschreibt, wie eine Manifest-Komponente aus WPGraphQL geladen wird. */
export interface ComponentDescriptor {
  /** Query mit Variablen $id und $preview. */
  query: DocumentNode;
  /** Root-Feld der Query (graphqlSingleName), z. B. "carouselSlide". */
  root: string;
  /** GraphQL-Feld mit gespiegeltem InnerBlocks-HTML (innerContent.contentMetaKey). */
  innerContentField?: string;
  /** Kind-Komponenten, deren IDs als JSON-Array im Feld idsField stehen. */
  children?: { descriptor: ComponentDescriptor; idsField: string };
}

/** Geladener CPT-Knoten einer Manifest-Komponente. */
export interface ManifestNode {
  id: string;
  /** Rohfelder aus GraphQL (camelCase), inkl. "attributes" als JSON-String. */
  raw: Record<string, unknown>;
  /** Geparste Block-Attribute (Klassen, Farben, Additional CSS …). */
  attributes: GeneralAttributes;
  /** Aus attributes.style.css abgeleitete Inline-Styles. */
  styles: CSSProperties;
  /** Gerenderter InnerBlocks-Inhalt, falls die Komponente innerContent hat. */
  innerContent: JSX.Element[] | null;
}

export interface ManifestRenderContext extends ManifestNode {
  children: ManifestNode[];
}

export type ManifestMapper = (ctx: ManifestRenderContext) => JSX.Element | Promise<JSX.Element>;

export function parseAttributes(value: unknown): GeneralAttributes {
  if (typeof value !== "string" || value.trim() === "") {
    return {} as GeneralAttributes;
  }
  try {
    return JSON.parse(value) as GeneralAttributes;
  } catch {
    return {} as GeneralAttributes;
  }
}

export function parseIdList(value: unknown): string[] {
  if (typeof value !== "string" || value.trim() === "") {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((id) => !!id).map((id) => String(id)) : [];
  } catch {
    return [];
  }
}

export async function renderHtmlContent(html: unknown): Promise<JSX.Element[]> {
  return parseHtmlWithComponents(prepareHtmlContent(typeof html === "string" ? html : ""));
}

export async function loadNode(descriptor: ComponentDescriptor, id: string): Promise<ManifestNode | null> {
  const data = await fetchGraphQL<Record<string, Record<string, unknown> | null>>(print(descriptor.query), { id });
  const raw = data?.[descriptor.root];
  if (!raw) {
    return null;
  }
  const attributes = parseAttributes(raw.attributes);
  return {
    id,
    raw,
    attributes,
    styles: parseStyleString(attributes.style?.css ?? ""),
    innerContent: descriptor.innerContentField ? await renderHtmlContent(raw[descriptor.innerContentField]) : null,
  };
}

/**
 * Lädt eine Komponente samt Kindern und rendert sie über den Mapper.
 * Kinder werden in Reihenfolge der ID-Liste geladen; leere IDs werden übersprungen.
 */
export async function renderManifestComponent(
  descriptor: ComponentDescriptor,
  id: string,
  mapper: ManifestMapper,
): Promise<JSX.Element> {
  const node = await loadNode(descriptor, id);
  if (!node) {
    return <></>;
  }
  const children: ManifestNode[] = [];
  if (descriptor.children) {
    for (const childId of parseIdList(node.raw[descriptor.children.idsField])) {
      const child = await loadNode(descriptor.children.descriptor, childId);
      if (child) {
        children.push(child);
      }
    }
  }
  return mapper({ ...node, children });
}

/* ------------------------------------------------------------------ */
/* Standard-Mapper für Komponenten ohne eigenen mapper.tsx            */
/* ------------------------------------------------------------------ */

export type PropSource =
  | { field: string }
  | { const: unknown }
  | { innerContent: true }
  | { children: { map?: Record<string, ChildPropSource> } };

export type ChildPropSource = { field: string } | { innerContent: true } | { const: unknown };

function resolveChildProp(node: ManifestNode, source: ChildPropSource): unknown {
  if ("field" in source) {
    return node.raw[source.field];
  }
  if ("innerContent" in source) {
    return node.innerContent ?? null;
  }
  return source.const;
}

/**
 * Baut aus der Prop-Zuordnung des Manifests einen Mapper.
 * Feldnamen sind die GraphQL-Feldnamen (camelCase).
 */
export function createDefaultMapper(
  Component: ComponentType<Record<string, unknown>>,
  props: Record<string, PropSource>,
  wrapperClassName = "",
): ManifestMapper {
  return (ctx) => {
    const resolved: Record<string, unknown> = {};
    for (const [prop, source] of Object.entries(props)) {
      if ("field" in source) {
        resolved[prop] = ctx.raw[source.field];
      } else if ("innerContent" in source) {
        resolved[prop] = ctx.innerContent ?? null;
      } else if ("children" in source) {
        const map = source.children.map ?? {};
        resolved[prop] = ctx.children.map((child) =>
          Object.fromEntries(Object.entries(map).map(([key, src]) => [key, resolveChildProp(child, src)])),
        );
      } else {
        resolved[prop] = source.const;
      }
    }
    return (
      <div style={ctx.styles} className={cn(wrapperClassName, ctx.attributes.className)}>
        <Component {...resolved} />
      </div>
    );
  };
}

export type { ReactNode };
