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
import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { api, errorText } from './api';

const STATUS = {
	draft: __( 'Entwurf, noch nicht live', 'nextpress-vibe-coder' ),
	applying: __( 'Wird übernommen …', 'nextpress-vibe-coder' ),
	applied: __( 'Übernommen, ist live', 'nextpress-vibe-coder' ),
	discarded: __( 'Verworfen', 'nextpress-vibe-coder' ),
	reverted: __( 'Rückgängig gemacht', 'nextpress-vibe-coder' ),
	failed: __( 'Fehlgeschlagen', 'nextpress-vibe-coder' ),
};

/** Zusammenfassung eines Changesets (von WP erzeugt) mit Übernehmen / Verwerfen / Rückgängig. */
export function ChangesetCard( { changeset, busy, onChanged } ) {
	const [ working, setWorking ] = useState( '' );
	const [ error, setError ] = useState( '' );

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
				<strong>{ __( 'Änderungen', 'nextpress-vibe-coder' ) }</strong>
				<span className="npvc-changeset__status">{ STATUS[ changeset.status ] || changeset.status }</span>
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
			{ changeset.error && changeset.status === 'draft' && (
				<Notice status="warning" isDismissible={ false }>{ changeset.error }</Notice>
			) }
			{ error && <Notice status="error" isDismissible={ false }>{ error }</Notice> }
			<div className="npvc-changeset__actions">
				{ changeset.status === 'draft' && (
					<>
						<Button variant="primary" isBusy={ working === 'apply' } disabled={ !! working || busy } onClick={ () => run( 'apply' ) }>
							{ __( 'Übernehmen', 'nextpress-vibe-coder' ) }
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
