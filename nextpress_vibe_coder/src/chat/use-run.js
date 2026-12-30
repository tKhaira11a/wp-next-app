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

import { useEffect, useRef, useState } from '@wordpress/element';
import { api, eventsUrl } from './api';

/**
 * Verfolgt einen laufenden Run: SSE über den WP-Proxy, bei Problemen Long-Polling.
 * Liefert den Live-Zustand (gestreamter Text, Tool-Schritte, Fehler) und ruft onEnd auf.
 */
export function useRun( runId, onEnd ) {
	const [ live, setLive ] = useState( { text: '', steps: [], error: '', segments: [] } );
	const seqRef = useRef( 0 );
	const onEndRef = useRef( onEnd );
	onEndRef.current = onEnd;

	useEffect( () => {
		if ( ! runId ) {
			return undefined;
		}
		let stopped = false;
		let source = null;
		let failures = 0;
		seqRef.current = 0;
		setLive( { text: '', steps: [], error: '', segments: [] } );

		const handle = ( event ) => {
			if ( event.seq <= seqRef.current && event.type !== 'end' ) {
				return;
			}
			seqRef.current = Math.max( seqRef.current, event.seq );
			switch ( event.type ) {
				case 'text':
					setLive( ( s ) => ( { ...s, text: s.text + event.delta } ) );
					break;
				case 'message':
					// Abgeschlossener Text einer Runde: Live-Text zurücksetzen, als Segment behalten.
					setLive( ( s ) => ( { ...s, text: '', segments: [ ...s.segments, event.text ] } ) );
					break;
				case 'tool':
					setLive( ( s ) => {
						const steps = s.steps.filter( ( step ) => step.id !== event.id );
						return { ...s, steps: [ ...steps, event ] };
					} );
					break;
				case 'error':
					setLive( ( s ) => ( { ...s, error: event.message, errorDetail: event.detail || '' } ) );
					break;
				case 'end':
					finish();
					break;
			}
		};

		const finish = () => {
			if ( stopped ) {
				return;
			}
			stopped = true;
			if ( source ) {
				source.close();
			}
			onEndRef.current();
		};

		const poll = async () => {
			while ( ! stopped ) {
				try {
					const data = await api.pollEvents( runId, seqRef.current );
					( data.events || [] ).forEach( handle );
					failures = 0;
				} catch ( e ) {
					failures++;
					if ( failures > 5 ) {
						finish();
						return;
					}
					await new Promise( ( r ) => setTimeout( r, 2000 ) );
				}
			}
		};

		if ( window.EventSource ) {
			source = new window.EventSource( eventsUrl( runId, 0 ) );
			source.onmessage = ( message ) => {
				failures = 0;
				try {
					handle( JSON.parse( message.data ) );
				} catch ( e ) {
					// Ungültiges Event ignorieren.
				}
			};
			source.onerror = () => {
				// Der Browser verbindet sich selbst neu (Last-Event-ID). Klappt das wiederholt nicht
				// (z. B. puffernder Proxy), auf Long-Polling wechseln.
				failures++;
				if ( failures >= 3 && ! stopped ) {
					source.close();
					source = null;
					poll();
				}
			};
		} else {
			poll();
		}
		return () => {
			stopped = true;
			if ( source ) {
				source.close();
			}
		};
	}, [ runId ] );

	return live;
}
