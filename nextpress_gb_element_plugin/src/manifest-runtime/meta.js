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
 * Reine Hilfsfunktionen für Manifest-Blöcke (ohne React/WP-Abhängigkeiten).
 * Dieselben Regeln implementiert der PHP-Block-Composer
 * (includes/composer/class-nextpress-block-composer.php); Paritätstests sichern das ab.
 */

/** "slide_ids" → "slideIds" (identisch zur GraphQL-Feldbenennung in PHP). */
export const camelCase = ( key ) =>
	key.replace( /_([a-z0-9])/g, ( _, c ) => c.toUpperCase() );

export const fieldAttribute = ( field ) => field.attribute || camelCase( field.key );

export const fieldMetaType = ( field ) => {
	if ( field.metaType ) {
		return field.metaType;
	}
	if ( field.type === 'number' ) {
		return 'number';
	}
	if ( field.type === 'boolean' ) {
		return 'boolean';
	}
	return 'string';
};

export const fieldAttributeType = ( field ) => {
	if ( field.type === 'number' ) {
		return 'number';
	}
	if ( field.type === 'boolean' ) {
		return 'boolean';
	}
	return 'string';
};

/** Wert eines Feldes aus den Block-Attributen (mit Manifest-Default). */
export const fieldValue = ( field, attributes ) => {
	const value = attributes[ fieldAttribute( field ) ];
	return value === undefined || value === null ? field.default : value;
};

/** Wandelt einen Attributwert in den Meta-Typ um. undefined = Meta nicht setzen. */
export const toMetaValue = ( field, value ) => {
	const type = fieldMetaType( field );
	if ( value === undefined || value === null ) {
		return type === 'string' ? '' : undefined;
	}
	if ( type === 'number' ) {
		const n = Number( value );
		return Number.isFinite( n ) ? n : undefined;
	}
	if ( type === 'boolean' ) {
		return !! value;
	}
	return typeof value === 'string' ? value : String( value );
};

/** Entfernt Block-Kommentare und doppelte Leerzeilen (wie bisher in edit.js). */
export const stripBlockComments = ( html ) =>
	html.replace( /<!--[^>]*-->/g, '' ).replace( /\n\s*\n/g, '\n' );

/**
 * Baut die CPT-Meta eines Blocks.
 *
 * @param {Object}   manifest
 * @param {Object}   attributes    Block-Attribute
 * @param {Array}    innerBlocks   Kind-Blöcke (Gutenberg-Blockobjekte)
 * @param {Function} saveContentOf (block) => gespeichertes HTML des Blocks ohne eigene Kommentar-Delimiter
 */
export const buildMeta = ( manifest, attributes, innerBlocks = [], saveContentOf = () => '' ) => {
	const { instanceId, cptId, ...rest } = attributes; // eslint-disable-line no-unused-vars
	const meta = { attributes: JSON.stringify( rest ) };

	for ( const field of manifest.fields || [] ) {
		const value = toMetaValue( field, fieldValue( field, attributes ) );
		if ( value !== undefined ) {
			meta[ field.key ] = value;
		}
	}

	const childIds = () => JSON.stringify( innerBlocks.map( ( b ) => b.attributes?.cptId || null ) );

	if ( manifest.children ) {
		meta[ manifest.children.idsMetaKey ] = childIds();
	}
	if ( manifest.innerContent ) {
		meta[ manifest.innerContent.contentMetaKey ] = innerBlocks
			.map( ( b ) => stripBlockComments( saveContentOf( b ) ) )
			.join( '' );
		if ( manifest.innerContent.idsMetaKey ) {
			meta[ manifest.innerContent.idsMetaKey ] = childIds();
		}
	}
	return meta;
};

/** Inhalts-Token, wie save() es schreibt. */
export const tokenOpen = ( manifest, cptId ) =>
	manifest.token.style === 'wrapped'
		? `[$${ manifest.token.name }:${ cptId ?? '' }/]`
		: `[$${ manifest.token.name }:${ cptId ?? '' }]`;

export const tokenClose = ( manifest, cptId ) =>
	manifest.token.style === 'wrapped' ? `[/${ manifest.token.name }:${ cptId ?? '' }]` : '';

export const hasInnerBlocks = ( manifest ) => !! ( manifest.children || manifest.innerContent );
