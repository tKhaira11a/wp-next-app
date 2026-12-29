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

import { Button, Notice } from '@wordpress/components';
import { useEffect, useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { api, errorText } from './api';

const STATUS = {
	draft: __( 'Entwurf, noch nicht live', 'nextpress-vibe-coder' ),
	applying: __( 'Wird übernommen …', 'nextpress-vibe-coder' ),
	applied: __( 'Übernommen, ist live', 'nextpress-vibe-coder' ),
	discarded: __( 'Verworfen', 'nextpress-vibe-coder' ),
	reverted: __( 'Rückgängig gemacht', 'nextpress-vibe-coder' ),
	failed: __( 'Fehlgeschlagen', 'nextpress-vibe-coder' ),
	building: __( 'Wird gebaut …', 'nextpress-vibe-coder' ),
	reverting: __( 'Wird zurückgesetzt …', 'nextpress-vibe-coder' ),
};

const CODE_STATUS = {
	draft: __( 'Vorschlag, noch nicht gebaut', 'nextpress-vibe-coder' ),
	applied: __( 'Gebaut, als Block verfügbar', 'nextpress-vibe-coder' ),
	failed: __( 'Build fehlgeschlagen, Website unverändert', 'nextpress-vibe-coder' ),
};

const POLL_MS = 3000;

/** Während Build/Rollback den Stand alle paar Sekunden neu laden; am Ende die Unterhaltung aktualisieren. */
function useLiveChangeset( changeset, onChanged ) {
	const [ live, setLive ] = useState( changeset );
	useEffect( () => setLive( changeset ), [ changeset ] );
	const active = live.status === 'building' || live.status === 'reverting';
	useEffect( () => {
		if ( ! active ) {
			return undefined;
		}
		let stopped = false;
		const timer = window.setInterval( async () => {
			try {
				const next = await api.getChangeset( live.id );
				if ( stopped ) {
					return;
				}
				setLive( next );
				if ( next.status !== 'building' && next.status !== 'reverting' ) {
					onChanged();
				}
			} catch ( e ) {
				// Nächster Versuch beim nächsten Intervall.
			}
		}, POLL_MS );
		return () => {
			stopped = true;
			window.clearInterval( timer );
		};
	}, [ active, live.id, onChanged ] );
	return live;
}

const ACTIONS = {
	added: __( 'neu', 'nextpress-vibe-coder' ),
	modified: __( 'geändert', 'nextpress-vibe-coder' ),
	moved: __( 'verschoben', 'nextpress-vibe-coder' ),
	copied: __( 'kopiert', 'nextpress-vibe-coder' ),
	deleted: __( 'gelöscht', 'nextpress-vibe-coder' ),
};

/** Unified Diff zeilenweise einfärben. */
function Diff( { text } ) {
	if ( ! text ) {
		return null;
	}
	return (
		<pre className="npvc-diff">
			{ text.split( '\n' ).map( ( line, i ) => {
				let mod = '';
				if ( line.startsWith( '@@' ) ) {
					mod = ' npvc-diff__line--hunk';
				} else if ( line.startsWith( '+++' ) || line.startsWith( '---' ) ) {
					mod = ' npvc-diff__line--file';
				} else if ( line.startsWith( '+' ) ) {
					mod = ' npvc-diff__line--add';
				} else if ( line.startsWith( '-' ) ) {
					mod = ' npvc-diff__line--del';
				}
				return (
					<span key={ i } className={ `npvc-diff__line${ mod }` }>
						{ line }
						{ '\n' }
					</span>
				);
			} ) }
		</pre>
	);
}

/** M7: Änderungen der AI am Upload (Datei, Art, Begründung, Diff). */
function AiChanges( { item, draft, conversationId, onChanged } ) {
	const [ working, setWorking ] = useState( false );
	const [ error, setError ] = useState( '' );
	const changes = item.changes || [];
	if ( ! changes.length ) {
		return null;
	}
	const restore = async () => {
		setWorking( true );
		setError( '' );
		try {
			await api.restoreSource( conversationId, item.source.id, item.source.baseId );
			await onChanged();
		} catch ( e ) {
			setError( errorText( e, __( 'Das hat nicht geklappt.', 'nextpress-vibe-coder' ) ) );
		}
		setWorking( false );
	};
	return (
		<details className="npvc-changes">
			<summary>
				{ /* translators: %d: Anzahl Dateien */ sprintf( __( 'AI-Anpassungen am Upload (%d Dateien)', 'nextpress-vibe-coder' ), changes.length ) }
			</summary>
			<ul className="npvc-changes__list">
				{ changes.map( ( change ) => (
					<li key={ change.path } className="npvc-changes__item">
						<details>
							<summary>
								<span className={ `npvc-changes__action npvc-changes__action--${ change.action }` }>{ ACTIONS[ change.action ] || change.action }</span>
								<code className="npvc-changes__path">{ change.path }</code>
								{ change.from && (
									<span className="npvc-changes__from">
										{ /* translators: %s: alter Pfad */ sprintf( __( 'von %s', 'nextpress-vibe-coder' ), change.from ) }
									</span>
								) }
								{ change.aiCreated && <span className="npvc-changes__badge">{ __( 'von AI erstellt', 'nextpress-vibe-coder' ) }</span> }
								{ change.reason && <span className="npvc-changes__reason">{ change.reason }</span> }
							</summary>
							<Diff text={ change.diff } />
						</details>
					</li>
				) ) }
			</ul>
			{ draft && item.source && (
				<Button variant="link" isBusy={ working } disabled={ working } onClick={ restore }>
					{ __( 'Stand vor den AI-Anpassungen wiederherstellen', 'nextpress-vibe-coder' ) }
				</Button>
			) }
			{ error && <Notice status="error" isDismissible={ false }>{ error }</Notice> }
		</details>
	);
}

/** Zusammenfassung eines Changesets (von WP erzeugt) mit Übernehmen / Verwerfen / Rückgängig. */
export function ChangesetCard( { changeset: initial, busy, onChanged } ) {
	const [ working, setWorking ] = useState( '' );
	const [ error, setError ] = useState( '' );
	const changeset = useLiveChangeset( initial, onChanged );
	const isCode = changeset.kind === 'code';
	const build = changeset.build;
	const statusText = ( isCode && CODE_STATUS[ changeset.status ] ) || STATUS[ changeset.status ] || changeset.status;

	const run = async ( action ) => {
		setWorking( action );
		setError( '' );
		try {
			await api.changeset( changeset.id, action );
			await onChanged();
		} catch ( e ) {
			setError( errorText( e, __( 'Das hat nicht geklappt.', 'nextpress-vibe-coder' ) ) );
		}
		setWorking( '' );
	};

	return (
		<div className={ `npvc-changeset npvc-changeset--${ changeset.status }` }>
			<div className="npvc-changeset__head">
				<strong>{ isCode ? __( 'Komponenten', 'nextpress-vibe-coder' ) : __( 'Änderungen', 'nextpress-vibe-coder' ) }</strong>
				<span className="npvc-changeset__status">{ statusText }</span>
			</div>
			<ul className="npvc-changeset__items">
				{ changeset.items.map( ( item, index ) => (
					<li key={ index } className="npvc-changeset__item">
						<span className="npvc-changeset__title">{ item.title }</span>
						{ ( item.details || [] ).map( ( detail, i ) => (
							<span key={ i } className="npvc-changeset__detail">{ detail }</span>
						) ) }
						<AiChanges item={ item } draft={ changeset.status === 'draft' || changeset.status === 'failed' } conversationId={ changeset.conversationId } onChanged={ onChanged } />
						{ item.link && changeset.status === 'applied' && (
							<a className="npvc-changeset__link" href={ item.link } target="_blank" rel="noreferrer">
								{ __( 'Ansehen', 'nextpress-vibe-coder' ) }
							</a>
						) }
					</li>
				) ) }
			</ul>
			{ changeset.error && ( changeset.status === 'draft' || isCode ) && (
				<Notice status="warning" isDismissible={ false }>{ changeset.error }</Notice>
			) }
			{ isCode && build && ( build.status === 'queued' || build.status === 'running' ) && (
				<div className="npvc-build">
					<span className="npvc-build__spinner" aria-hidden="true" />
					<span className="npvc-build__message">{ build.message }</span>
				</div>
			) }
			{ isCode && build && build.log && ( build.status === 'failed' || build.status === 'rolled_back' ) && (
				<details className="npvc-build__log">
					<summary>{ __( 'Build-Protokoll', 'nextpress-vibe-coder' ) }</summary>
					<pre>{ build.log }</pre>
				</details>
			) }
			{ isCode && changeset.status === 'draft' && (
				<p className="npvc-changeset__hint">
					{ __( 'Übernehmen baut die Website neu (einige Minuten). Bis der Build erfolgreich ist, bleibt alles unverändert.', 'nextpress-vibe-coder' ) }
				</p>
			) }
			{ error && <Notice status="error" isDismissible={ false }>{ error }</Notice> }
			<div className="npvc-changeset__actions">
				{ ( changeset.status === 'draft' || ( isCode && changeset.status === 'failed' ) ) && (
					<>
						<Button variant="primary" isBusy={ working === 'apply' } disabled={ !! working || busy } onClick={ () => run( 'apply' ) }>
							{ isCode && changeset.status === 'failed' ? __( 'Erneut bauen', 'nextpress-vibe-coder' ) : __( 'Übernehmen', 'nextpress-vibe-coder' ) }
						</Button>
						<Button variant="tertiary" isBusy={ working === 'discard' } disabled={ !! working || busy } onClick={ () => run( 'discard' ) }>
							{ __( 'Verwerfen', 'nextpress-vibe-coder' ) }
						</Button>
					</>
				) }
				{ changeset.status === 'applied' && (
					<Button variant="secondary" isBusy={ working === 'revert' } disabled={ !! working } onClick={ () => run( 'revert' ) }>
						{ __( 'Rückgängig', 'nextpress-vibe-coder' ) }
					</Button>
				) }
			</div>
		</div>
	);
}
