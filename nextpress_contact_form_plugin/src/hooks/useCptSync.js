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

import { useEffect, useRef } from '@wordpress/element';

/**
 * cptId → clientId des Blocks, der den CPT-Eintrag "besitzt".
 * Modulweit, damit kopierte Blöcke (gleiche cptId, andere clientId) erkannt werden.
 */
const cptOwners = new Map();

/** Nur für Tests. */
export const __resetCptOwners = () => cptOwners.clear();

const IGNORED_KEYS = new Set( [ 'instanceId', 'originalContent', 'validationIssues', 'isValid', '__unstableBlockSource' ] );

/**
 * Stabile Signatur der zu synchronisierenden Daten. Änderungen an instanceId
 * und Editor-internen Feldern lösen kein Update aus.
 */
export const syncSignature = ( value ) => {
	try {
		return JSON.stringify( value, ( key, val ) => ( IGNORED_KEYS.has( key ) ? undefined : val ) );
	} catch ( e ) {
		return String( Math.random() );
	}
};

/**
 * Synchronisiert einen Gutenberg-Block mit seinem CPT-Eintrag.
 *
 * Regeln:
 * - Ein CPT-Eintrag wird genau dann angelegt, wenn der Block noch keine cptId hat
 *   oder seine cptId bereits von einem anderen Block im Editor belegt ist (Kopie/Duplikat).
 *   Das Öffnen einer bestehenden Seite legt keine neuen Einträge an.
 * - Pro Block-Instanz wird höchstens ein Create gleichzeitig ausgeführt.
 * - Updates laufen nur, wenn sich die synchronisierten Daten seit dem Laden bzw. dem
 *   letzten Sync tatsächlich geändert haben (debounced). Bloßes Öffnen schreibt nichts.
 * - Block-Attribute werden durch den Hook nicht verändert (die Seite wird nicht "dirty").
 *
 * @param {Object}   args
 * @param {string}   args.clientId
 * @param {Object}   args.attributes
 * @param {Function} [args.setAttributes]        Nicht mehr benötigt, aus Kompatibilitätsgründen akzeptiert.
 * @param {Array}    [args.watchedAttributes]    Veraltet: es werden immer alle Attribute beobachtet.
 * @param {Array}    [args.externalDependencies] Weitere zu beobachtende Werte (z. B. innerBlocks).
 * @param {Function} args.createCallback         Legt den CPT-Eintrag an und setzt cptId.
 * @param {Function} args.updateCallback         Aktualisiert den CPT-Eintrag.
 * @param {number}   [args.debounceDelay=3000]
 */
export const useCptSync = ( {
	clientId,
	attributes,
	externalDependencies = [],
	createCallback,
	updateCallback,
	debounceDelay = 3000,
} ) => {
	const { cptId } = attributes;

	const createRef = useRef( createCallback );
	const updateRef = useRef( updateCallback );
	createRef.current = createCallback;
	updateRef.current = updateCallback;

	// cptId, die beim Mount bereits einem anderen Block gehörte (→ Duplikat).
	const duplicateOfRef = useRef( undefined );
	if ( duplicateOfRef.current === undefined ) {
		const owner = cptId ? cptOwners.get( cptId ) : undefined;
		duplicateOfRef.current = owner && owner !== clientId ? cptId : null;
	}

	const needsCreate = ! cptId || cptId === duplicateOfRef.current;
	const hasCreatedCPT = ! needsCreate;

	// Besitz der cptId registrieren / freigeben.
	useEffect( () => {
		if ( ! hasCreatedCPT ) {
			return undefined;
		}
		cptOwners.set( cptId, clientId );
		return () => {
			if ( cptOwners.get( cptId ) === clientId ) {
				cptOwners.delete( cptId );
			}
		};
	}, [ cptId, clientId, hasCreatedCPT ] );

	// Genau ein Create, falls nötig.
	const creatingRef = useRef( false );
	useEffect( () => {
		if ( ! needsCreate || creatingRef.current || ! createRef.current ) {
			return;
		}
		creatingRef.current = true;
		Promise.resolve()
			.then( () => createRef.current() )
			.catch( ( error ) => {
				// eslint-disable-next-line no-console
				console.error( 'Failed to create CPT entry:', error );
			} )
			.finally( () => {
				creatingRef.current = false;
			} );
	}, [ needsCreate ] );

	// Debounced Update nur bei echter Änderung.
	const signature = syncSignature( [ attributes, ...externalDependencies ] );
	const lastSyncedRef = useRef( null );
	useEffect( () => {
		if ( ! hasCreatedCPT ) {
			lastSyncedRef.current = null;
			return undefined;
		}
		if ( lastSyncedRef.current === null ) {
			// Ausgangszustand nach Laden bzw. nach dem Create: nichts schreiben.
			lastSyncedRef.current = signature;
			return undefined;
		}
		if ( lastSyncedRef.current === signature || ! updateRef.current ) {
			return undefined;
		}
		const timeout = setTimeout( () => {
			lastSyncedRef.current = signature;
			updateRef.current();
		}, debounceDelay );
		return () => clearTimeout( timeout );
	}, [ hasCreatedCPT, signature, debounceDelay ] );

	return {
		hasCreatedCPT,
		// Kompatibilität mit bestehenden Blöcken; der Zustand wird aus cptId abgeleitet.
		setHasCreatedCPT: () => {},
	};
};
