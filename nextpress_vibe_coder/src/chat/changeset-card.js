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
import { __ } from '@wordpress/i18n';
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
				<strong>{ isCode ? __( 'Neue Blöcke', 'nextpress-vibe-coder' ) : __( 'Änderungen', 'nextpress-vibe-coder' ) }</strong>
				<span className="npvc-changeset__status">{ statusText }</span>
			</div>
			<ul className="npvc-changeset__items">
				{ changeset.items.map( ( item, index ) => (
					<li key={ index } className="npvc-changeset__item">
						<span className="npvc-changeset__title">{ item.title }</span>
						{ ( item.details || [] ).map( ( detail, i ) => (
							<span key={ i } className="npvc-changeset__detail">{ detail }</span>
						) ) }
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
