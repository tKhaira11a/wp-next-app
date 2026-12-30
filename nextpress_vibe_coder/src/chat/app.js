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

import { Button, Notice, Spinner } from '@wordpress/components';
import { useCallback, useEffect, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { api, config, errorText } from './api';
import { Composer } from './composer';
import { buildTimeline, ErrorNote, Text, TimelineItem, ToolStep } from './message';
import { useRun } from './use-run';

export function App() {
	const [ list, setList ] = useState( null );
	const [ currentId, setCurrentId ] = useState( null );
	const [ conversation, setConversation ] = useState( null );
	const [ runId, setRunId ] = useState( null );
	const [ pending, setPending ] = useState( null );
	const [ error, setError ] = useState( '' );
	const endRef = useRef();

	const loadList = useCallback( async () => {
		try {
			setList( await api.conversations() );
		} catch ( e ) {
			setError( errorText( e, __( 'Unterhaltungen konnten nicht geladen werden.', 'nextpress-vibe-coder' ) ) );
		}
	}, [] );

	const loadConversation = useCallback( async ( id ) => {
		if ( ! id ) {
			setConversation( null );
			setRunId( null );
			return;
		}
		try {
			const data = await api.conversation( id );
			setConversation( data );
			setRunId( data.activeRun ? data.activeRun.id : null );
		} catch ( e ) {
			setError( errorText( e, __( 'Unterhaltung konnte nicht geladen werden.', 'nextpress-vibe-coder' ) ) );
		}
	}, [] );

	useEffect( () => {
		loadList();
	}, [ loadList ] );

	useEffect( () => {
		loadConversation( currentId );
	}, [ currentId, loadConversation ] );

	const onRunEnd = useCallback( async () => {
		setPending( null );
		await loadConversation( currentId );
		loadList();
	}, [ currentId, loadConversation, loadList ] );

	const live = useRun( runId, onRunEnd );

	useEffect( () => {
		endRef.current?.scrollIntoView( { block: 'end' } );
	}, [ conversation, live, pending ] );

	// Uploads von Komponenten brauchen eine Unterhaltung, bevor die erste Nachricht gesendet ist.
	const ensureConversation = async () => {
		if ( currentId ) {
			return currentId;
		}
		const created = await api.createConversation();
		setConversation( created );
		setCurrentId( created.id );
		loadList();
		return created.id;
	};

	const send = async ( text, attachments, sources = [] ) => {
		setError( '' );
		let id = currentId;
		try {
			id = await ensureConversation();
			setPending( { text, attachments } );
			const run = await api.startRun( id, text, attachments, sources );
			await loadConversation( id );
			setRunId( run.runId );
			setPending( null );
			loadList();
			return true;
		} catch ( e ) {
			setPending( null );
			setError( errorText( e, __( 'Die Anfrage konnte nicht gestartet werden.', 'nextpress-vibe-coder' ) ) );
			if ( id ) {
				loadConversation( id );
			}
			return false;
		}
	};

	const cancel = async () => {
		if ( ! runId ) {
			return;
		}
		try {
			await api.cancelRun( runId );
		} catch ( e ) {
			setError( errorText( e, __( 'Abbrechen fehlgeschlagen.', 'nextpress-vibe-coder' ) ) );
		}
	};

	const archive = async ( id ) => {
		// eslint-disable-next-line no-alert
		if ( ! window.confirm( __( 'Unterhaltung archivieren? Übernommene Änderungen bleiben bestehen.', 'nextpress-vibe-coder' ) ) ) {
			return;
		}
		try {
			await api.archive( id );
			if ( id === currentId ) {
				setCurrentId( null );
			}
			loadList();
		} catch ( e ) {
			setError( errorText( e, __( 'Archivieren fehlgeschlagen.', 'nextpress-vibe-coder' ) ) );
		}
	};

	const running = !! runId;
	// Während eines Runs zeigt der Live-Stream (ab Event 0) dessen Schritte; gespeicherte Teile davon ausblenden.
	const shown = conversation ? conversation.messages.filter( ( m ) => ! running || m.role === 'user' || Number( m.runId ) !== Number( runId ) ) : [];
	const timeline = buildTimeline( shown );
	const changesets = conversation ? conversation.changesets || {} : {};
	const refresh = async () => {
		await loadConversation( currentId );
	};

	return (
		<div className="npvc-app">
			<aside className="npvc-app__sidebar">
				<Button variant="primary" className="npvc-app__new" onClick={ () => setCurrentId( null ) }>
					{ __( 'Neue Unterhaltung', 'nextpress-vibe-coder' ) }
				</Button>
				{ list === null ? (
					<Spinner />
				) : (
					<ul className="npvc-conversations">
						{ list.map( ( item ) => (
							<li key={ item.id } className={ `npvc-conversations__item${ item.id === currentId ? ' npvc-conversations__item--active' : '' }` }>
								<button type="button" className="npvc-conversations__open" onClick={ () => setCurrentId( item.id ) }>
									{ item.title }
								</button>
								<button
									type="button"
									className="npvc-conversations__archive"
									aria-label={ __( 'Archivieren', 'nextpress-vibe-coder' ) }
									onClick={ () => archive( item.id ) }
								>
									×
								</button>
							</li>
						) ) }
					</ul>
				) }
			</aside>
			<main className="npvc-app__main">
				{ ! config.configured && (
					<Notice status="warning" isDismissible={ false }>
						{ __( 'Es ist noch kein AI-Provider eingerichtet. Bitte einen Administrator, das in den Vibe-Coder-Einstellungen zu tun.', 'nextpress-vibe-coder' ) }
					</Notice>
				) }
				<div className="npvc-app__messages" aria-live="polite">
					{ ! conversation && ! pending && (
						<div className="npvc-app__empty">
							<h2>{ __( 'Was möchtest du an deiner Website ändern?', 'nextpress-vibe-coder' ) }</h2>
							<p>
								{ __( 'Beschreibe es in eigenen Worten, zum Beispiel: „Leg eine Seite ‚Über uns‘ mit einem Hero und einer Timeline an.“ Ich bereite die Änderungen als Entwurf vor; live geht erst, was du übernimmst.', 'nextpress-vibe-coder' ) }
							</p>
						</div>
					) }
					{ timeline.map( ( item ) => (
						<TimelineItem key={ item.id } item={ item } changesets={ changesets } busy={ running } onChanged={ refresh } />
					) ) }
					{ pending && (
						<div className="npvc-message npvc-message--user npvc-message--pending">
							<Text text={ pending.text } />
						</div>
					) }
					{ running && (
						<div className="npvc-app__live">
							{ live.segments.map( ( text, index ) => (
								<div key={ index } className="npvc-message npvc-message--assistant">
									<Text text={ text } />
								</div>
							) ) }
							{ live.text && (
								<div className="npvc-message npvc-message--assistant npvc-message--streaming">
									<Text text={ live.text } />
								</div>
							) }
							{ live.steps.length > 0 && (
								<ul className="npvc-steps">
									{ live.steps.map( ( step ) => (
										<ToolStep
											key={ step.id }
											label={ step.label }
											state={ step.phase === 'start' ? 'running' : step.ok ? 'ok' : 'error' }
											error={ step.error }
										/>
									) ) }
								</ul>
							) }
							{ live.error && <ErrorNote text={ live.error } detail={ live.errorDetail } /> }
							<div className="npvc-app__working">
								<Spinner /> { __( 'Arbeitet …', 'nextpress-vibe-coder' ) }
							</div>
						</div>
					) }
					<div ref={ endRef } />
				</div>
				{ error && (
					<Notice status="error" onRemove={ () => setError( '' ) }>
						{ error }
					</Notice>
				) }
				<Composer
					disabled={ ! config.configured || running || !! pending }
					running={ running }
					onSend={ send }
					onCancel={ cancel }
					components={ !! config.components }
					ensureConversation={ ensureConversation }
					onPackage={ ( id ) => loadConversation( id ) }
				/>
			</main>
		</div>
	);
}
