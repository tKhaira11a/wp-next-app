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

import { __, sprintf } from '@wordpress/i18n';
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
					items.push( { kind: 'error', id: `err-${ m.id }-${ i }`, text: p.text, detail: p.detail } );
				} else if ( p.type === 'changeset_event' ) {
					items.push( { kind: 'event', id: `ev-${ m.id }-${ i }`, event: p.event } );
				} else if ( p.type === 'package_check' ) {
					items.push( { kind: 'package', id: `pkg-${ m.id }-${ i }`, check: p } );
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
			return <ErrorNote text={ item.text } detail={ item.detail } />;
		case 'event':
			return <div className="npvc-message npvc-message--event">{ EVENTS[ item.event ] || item.event }</div>;
		case 'package':
			return <PackageCheck check={ item.check } />;
	}
	return null;
}

/** Fehler eines Runs: deutsche Meldung plus, falls vorhanden, die Originalmeldung des Providers. */
export function ErrorNote( { text, detail } ) {
	return (
		<div className="npvc-message npvc-message--error">
			<p className="npvc-message__error-text">{ text }</p>
			{ detail && (
				<p className="npvc-message__error-detail">
					{ __( 'Meldung des Providers:', 'nextpress-vibe-coder' ) } <code>{ detail }</code>
				</p>
			) }
		</div>
	);
}

const VARIANTS = {
	A: __( 'Variante A: Next-Komponente, Editor wird generiert', 'nextpress-vibe-coder' ),
	B: __( 'Variante B: eigener Editor für eine vorhandene Komponente', 'nextpress-vibe-coder' ),
	C: __( 'Variante C: Next-Komponente mit eigenem Editor', 'nextpress-vibe-coder' ),
};

/** Ergebnis der Paket-Prüfung (Vertrag): Fehlerliste mit Datei, Zeile und Regel. */
function PackageCheck( { check } ) {
	const problems = check.problems || [];
	const errors = problems.filter( ( p ) => p.severity === 'error' );
	const warnings = problems.filter( ( p ) => p.severity !== 'error' );
	const line = ( p ) => `${ p.file || '' }${ p.file && p.line ? `:${ p.line }` : '' }`;
	return (
		<div className={ `npvc-package npvc-package--${ check.ok ? 'ok' : 'error' }` }>
			<div className="npvc-package__title">
				{ check.ok
					? /* translators: %s: Dateiname */ sprintf( __( 'Paket „%s“ erfüllt den Vertrag.', 'nextpress-vibe-coder' ), check.name )
					: /* translators: 1: Dateiname, 2: Anzahl Fehler */ sprintf( __( 'Paket „%1$s“ abgelehnt: %2$d Fehler. Es wurde nichts übernommen.', 'nextpress-vibe-coder' ), check.name, errors.length ) }
			</div>
			{ check.ok && check.variant && <div className="npvc-package__variant">{ VARIANTS[ check.variant ] || check.variant }</div> }
			{ [ ...errors, ...warnings ].length > 0 && (
				<ul className="npvc-package__problems">
					{ [ ...errors, ...warnings ].map( ( p, i ) => (
						<li key={ i } className={ `npvc-package__problem npvc-package__problem--${ p.severity === 'error' ? 'error' : 'warning' }` }>
							{ line( p ) && <code className="npvc-package__where">{ line( p ) }</code> }
							<code className="npvc-package__rule">{ p.rule }</code>
							<span className="npvc-package__message">{ p.message }</span>
							{ p.hint && <span className="npvc-package__hint">{ p.hint }</span> }
						</li>
					) ) }
				</ul>
			) }
			{ ! check.ok && (
				<div className="npvc-package__help">
					{ __( 'Pakete vor dem Hochladen lokal prüfen: npm run vibe:validate -- <paket.zip> --snapshot <snapshot.json> (Snapshot unter Vibe-Coder → Komponenten).', 'nextpress-vibe-coder' ) }
				</div>
			) }
		</div>
	);
}
