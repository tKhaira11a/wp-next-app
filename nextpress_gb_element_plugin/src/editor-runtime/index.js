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
 * Gemeinsame Laufzeit-Helfer für eigenen Gutenberg-Block-Code in Komponenten-Paketen.
 * Import im Paket: `import { useCptSync, childCptIds } from '@nextpress/editor';`
 * (Alias in webpack.config.js). Pakete bringen keine eigenen Kopien dieser Helfer mit:
 * Veraltete Kopien haben beim Öffnen einer Seite doppelte CPT-Einträge angelegt.
 * Vertrag: docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md, Abschnitt "Gemeinsame Laufzeit-Helfer".
 */

export { useCptSync } from '../hooks/useCptSync';

/**
 * CPT-IDs der Kind-Blöcke in Reihenfolge, wie sie im Meta-Feld children.idsMetaKey
 * (JSON-Array von Zahlen) gespeichert werden. Kinder ohne cptId werden ausgelassen.
 *
 * @param {Array} innerBlocks
 * @return {number[]} IDs
 */
export const childCptIds = ( innerBlocks = [] ) =>
	innerBlocks.map( ( block ) => Number( block?.attributes?.cptId ) ).filter( ( id ) => Number.isInteger( id ) && id > 0 );
