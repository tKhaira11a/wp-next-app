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

import { __ } from '@wordpress/i18n';
import { ChangesetCard } from './changeset-card';

/** Kurzer Status eines Werkzeug-Schritts ("Seite anlegen ✓"). */
export function ToolStep( { label, state, error } ) {
	return (
		<li className={ `npvc-step npvc-step--${ state }` } title={ error || undefined }>
			<span className="npvc-step__icon" aria-hidden="true">
				{ state === 'running' ? '…' : state === 'ok' ? '✓' : '!' }
			</span>
			<span className="npvc-step__label">{ label }</span>
			{ error && <span className="npvc-step__error">{ error }</span> }
		</li>
	);
}

/** Text mit Absätzen (kein HTML: Modellausgabe ist Daten). */
export function Text( { text } ) {
	return text
		.split( /\n{2,}/ )
		.filter( ( p ) => p.trim() )
		.map( ( paragraph, index ) => (
			<p key={ index } className="npvc-message__text">
				{ paragraph.split( '\n' ).map( ( line, i, all ) => (
					<span key={ i }>
						{ line }
						{ i < all.length - 1 && <br /> }
					</span>
				) ) }
			</p>
		) );
}

/**
 * Gruppiert die gespeicherten Nachrichten eines Runs zu einem Block: Texte, Werkzeug-Schritte
 * (Aufruf + Ergebnis zusammengeführt), Fehler und Changeset-Karten.
 */
export function buildTimeline( messages ) {
	const items = [];
	const results = {};
	messages.forEach( ( m ) => {
		if ( m.role === 'tool' ) {
			m.parts.forEach( ( p ) => {
				if ( p.type === 'tool_result' ) {
					results[ p.toolCallId ] = p;
				}
			} );
		}
	} );
	messages.forEach( ( m ) => {
		if ( m.role === 'user' ) {
			items.push( { kind: 'user', id: m.id, parts: m.parts } );
			return;
		}
		if ( m.role === 'assistant' ) {
			m.parts.forEach( ( p, i ) => {
				if ( p.type === 'text' && p.text.trim() ) {
					items.push( { kind: 'text', id: `${ m.id }-${ i }`, text: p.text } );
				} else if ( p.type === 'tool_call' ) {
					const result = results[ p.id ];
					let state = 'error';
					if ( ! result ) {
						state = 'cancelled';
					} else if ( result.ok ) {
						state = 'ok';
					}
					const last = items[ items.length - 1 ];
					const step = { id: p.id, label: p.label, state, error: result && ! result.ok ? result.error : '' };
					if ( last && last.kind === 'steps' ) {
						last.steps.push( step );
					} else {
						items.push( { kind: 'steps', id: `steps-${ p.id }`, steps: [ step ] } );
					}
				}
			} );
			return;
		}
		if ( m.role === 'system_note' ) {
			m.parts.forEach( ( p, i ) => {
				if ( p.type === 'changeset_ref' ) {
					items.push( { kind: 'changeset', id: `cs-${ m.id }`, changesetId: String( p.changesetId ) } );
				} else if ( p.type === 'error' ) {
					items.push( { kind: 'error', id: `err-${ m.id }-${ i }`, text: p.text } );
				} else if ( p.type === 'changeset_event' ) {
					items.push( { kind: 'event', id: `ev-${ m.id }-${ i }`, event: p.event } );
				}
			} );
		}
	} );
	// Ein offenes Changeset wird über mehrere Runs fortgeschrieben: nur die letzte Karte zeigen.
	const lastRef = {};
	items.forEach( ( item, index ) => {
		if ( item.kind === 'changeset' ) {
			lastRef[ item.changesetId ] = index;
		}
	} );
	return items.filter( ( item, index ) => item.kind !== 'changeset' || lastRef[ item.changesetId ] === index );
}

const EVENTS = {
	applied: __( 'Änderungen übernommen.', 'nextpress-vibe-coder' ),
	discarded: __( 'Änderungen verworfen.', 'nextpress-vibe-coder' ),
	reverted: __( 'Änderungen rückgängig gemacht.', 'nextpress-vibe-coder' ),
	build_started: __( 'Build gestartet. Die Website bleibt unverändert, bis er erfolgreich ist.', 'nextpress-vibe-coder' ),
	built: __( 'Build erfolgreich: Die Komponente ist jetzt als Block verfügbar.', 'nextpress-vibe-coder' ),
	build_failed: __( 'Build fehlgeschlagen. Die Website ist unverändert.', 'nextpress-vibe-coder' ),
	revert_started: __( 'Komponente wird zurückgesetzt …', 'nextpress-vibe-coder' ),
	revert_failed: __( 'Zurücksetzen fehlgeschlagen. Die Komponente ist weiter aktiv.', 'nextpress-vibe-coder' ),
};

export function TimelineItem( { item, changesets, busy, onChanged } ) {
	switch ( item.kind ) {
		case 'user':
			return (
				<div className="npvc-message npvc-message--user">
					{ item.parts.map( ( p, i ) => {
						if ( p.type === 'image' ) {
							return <img key={ i } className="npvc-message__image" src={ p.url } alt="" />;
						}
						if ( p.type === 'component_source' ) {
							return (
								<span key={ i } className="npvc-source npvc-source--sent">
									<span className="npvc-source__name">{ p.name || __( 'Komponente', 'nextpress-vibe-coder' ) }</span>
									<span className="npvc-source__files">{ ( p.files || [] ).slice( 0, 4 ).join( ', ' ) }</span>
								</span>
							);
						}
						return <Text key={ i } text={ p.text || '' } />;
					} ) }
				</div>
			);
		case 'text':
			return (
				<div className="npvc-message npvc-message--assistant">
					<Text text={ item.text } />
				</div>
			);
		case 'steps':
			return (
				<ul className="npvc-steps">
					{ item.steps.map( ( step ) => (
						<ToolStep key={ step.id } { ...step } />
					) ) }
				</ul>
			);
		case 'changeset': {
			const changeset = changesets[ item.changesetId ];
			return changeset ? <ChangesetCard changeset={ changeset } busy={ busy } onChanged={ onChanged } /> : null;
		}
		case 'error':
			return <div className="npvc-message npvc-message--error">{ item.text }</div>;
		case 'event':
			return <div className="npvc-message npvc-message--event">{ EVENTS[ item.event ] || item.event }</div>;
	}
	return null;
}
