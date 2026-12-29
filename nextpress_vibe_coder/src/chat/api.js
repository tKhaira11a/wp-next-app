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

import apiFetch from '@wordpress/api-fetch';

const NS = '/nextpress-vibe/v1';

export const config = window.npvcChat || {};

export const api = {
	conversations: () => apiFetch( { path: `${ NS }/conversations` } ),
	createConversation: () => apiFetch( { path: `${ NS }/conversations`, method: 'POST', data: {} } ),
	conversation: ( id ) => apiFetch( { path: `${ NS }/conversations/${ id }` } ),
	rename: ( id, title ) => apiFetch( { path: `${ NS }/conversations/${ id }`, method: 'PATCH', data: { title } } ),
	archive: ( id ) => apiFetch( { path: `${ NS }/conversations/${ id }`, method: 'DELETE' } ),
	startRun: ( id, text, attachments, sources = [] ) =>
		apiFetch( { path: `${ NS }/conversations/${ id }/runs`, method: 'POST', data: { text, attachments, sources } } ),
	cancelRun: ( id ) => apiFetch( { path: `${ NS }/runs/${ id }`, method: 'DELETE' } ),
	changeset: ( id, action ) => apiFetch( { path: `${ NS }/changesets/${ id }/${ action }`, method: 'POST' } ),
	getChangeset: ( id ) => apiFetch( { path: `${ NS }/changesets/${ id }` } ),
	uploadComponent: ( conversationId, files, addToSource = 0 ) => {
		const body = new window.FormData();
		Array.from( files ).forEach( ( file ) => body.append( 'files[]', file, file.name ) );
		if ( addToSource ) {
			body.append( 'source_id', String( addToSource ) );
		}
		return apiFetch( { path: `${ NS }/conversations/${ conversationId }/component-sources`, method: 'POST', body } );
	},
	restoreSource: ( conversationId, sourceId, revision ) =>
		apiFetch( { path: `${ NS }/conversations/${ conversationId }/component-sources/${ sourceId }/restore`, method: 'POST', data: { revision } } ),
	pollEvents: ( id, after ) => apiFetch( { path: `${ NS }/runs/${ id }/events?mode=poll&after=${ after }` } ),
	uploadImage: ( file ) => {
		const body = new window.FormData();
		body.append( 'file', file, file.name );
		return apiFetch( { path: '/wp/v2/media', method: 'POST', body } );
	},
};

/** EventSource-URL des Runs (Cookie-Auth über _wpnonce, da EventSource keine Header setzen kann). */
export function eventsUrl( runId, after ) {
	const base = config.restUrl.replace( /\/$/, '' );
	const sep = base.includes( '?' ) ? '&' : '?';
	return `${ base }${ NS }/runs/${ runId }/events${ sep }after=${ after }&_wpnonce=${ encodeURIComponent( config.nonce ) }`;
}

/** Fehlertext aus apiFetch-Fehlern. */
export function errorText( error, fallback ) {
	return ( error && error.message ) || fallback;
}
