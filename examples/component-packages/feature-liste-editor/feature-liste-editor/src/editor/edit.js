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
import { InnerBlocks, InspectorControls, RichText, PlainText, useBlockProps, store as blockEditorStore } from '@wordpress/block-editor';
import { DatePicker, Dropdown, Button, PanelBody } from '@wordpress/components';
import { useDispatch, useSelect } from '@wordpress/data';
import { useCptSync, childCptIds } from '@nextpress/editor';

const TEXTDOMAIN = 'feature-liste-editor';
const CHILD = 'nextpress-block/feature-eintrag';

/** Datum aus dem Picker (ISO mit Uhrzeit) als JJJJ-MM-TT, wie es das Feld stand_datum erwartet. */
const toDay = ( value ) => ( value ? String( value ).slice( 0, 10 ) : '' );

export default function Edit( { attributes, setAttributes, clientId } ) {
	const { cptId, listeTitel, listeIntro, standDatum } = attributes;
	const { saveEntityRecord } = useDispatch( 'core' );
	const innerBlocks = useSelect(
		( select ) => select( blockEditorStore ).getBlock( clientId )?.innerBlocks || [],
		[ clientId ]
	);

	const meta = () => ( {
		attributes: JSON.stringify( attributes ),
		liste_titel: listeTitel || '',
		liste_intro: listeIntro || '',
		stand_datum: standDatum || '',
		eintrag_ids: JSON.stringify( childCptIds( innerBlocks ) ),
	} );

	useCptSync( {
		clientId,
		attributes,
		externalDependencies: [ innerBlocks ],
		createCallback: async () => {
			const post = await saveEntityRecord( 'postType', 'feature_liste', {
				title: `feature-liste-${ clientId }`,
				status: 'publish',
				meta: meta(),
			} );
			if ( post?.id ) {
				setAttributes( { cptId: post.id } );
			}
		},
		updateCallback: async () => {
			if ( cptId ) {
				await saveEntityRecord( 'postType', 'feature_liste', { id: cptId, meta: meta() } );
			}
		},
	} );

	return (
		<div { ...useBlockProps( { className: 'np-feature-liste-editor' } ) }>
			<InspectorControls>
				<PanelBody title={ __( 'Stand', TEXTDOMAIN ) }>
					<Dropdown
						renderToggle={ ( { onToggle } ) => (
							<Button variant="secondary" onClick={ onToggle }>
								{ standDatum || __( 'Datum wählen', TEXTDOMAIN ) }
							</Button>
						) }
						renderContent={ () => (
							<DatePicker currentDate={ standDatum || null } onChange={ ( value ) => setAttributes( { standDatum: toDay( value ) } ) } />
						) }
					/>
					{ standDatum && (
						<Button variant="link" isDestructive onClick={ () => setAttributes( { standDatum: '' } ) }>
							{ __( 'Datum entfernen', TEXTDOMAIN ) }
						</Button>
					) }
				</PanelBody>
			</InspectorControls>
			<div className="np-feature-liste-editor__kopf">
				<RichText
					tagName="h2"
					className="np-feature-liste-editor__titel"
					value={ listeTitel }
					allowedFormats={ [] }
					placeholder={ __( 'Überschrift', TEXTDOMAIN ) }
					onChange={ ( value ) => setAttributes( { listeTitel: value } ) }
				/>
				<PlainText
					className="np-feature-liste-editor__intro"
					value={ listeIntro }
					placeholder={ __( 'Einleitung (optional)', TEXTDOMAIN ) }
					onChange={ ( value ) => setAttributes( { listeIntro: value } ) }
				/>
				{ ! cptId && <span className="np-feature-liste-editor__status">{ __( 'wird angelegt …', TEXTDOMAIN ) }</span> }
			</div>
			<div className="np-feature-liste-editor__eintraege">
				<InnerBlocks allowedBlocks={ [ CHILD ] } template={ [ [ CHILD ] ] } orientation="horizontal" />
			</div>
		</div>
	);
}
