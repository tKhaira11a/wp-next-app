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
import { InnerBlocks, useBlockProps, store as blockEditorStore } from '@wordpress/block-editor';
import { TextControl } from '@wordpress/components';
import { useSelect } from '@wordpress/data';
import { useEffect } from '@wordpress/element';
import { useCptSync } from '../hooks/useCptSync';

export default function Edit( { attributes, setAttributes, clientId } ) {
	const { title, skills, tagId } = attributes;
	const childIds = useSelect(
		( select ) => select( blockEditorStore ).getBlocks( clientId ).map( ( block ) => block.attributes.cptId ).filter( Boolean ),
		[ clientId ]
	);
	useEffect( () => {
		if ( JSON.stringify( childIds ) !== JSON.stringify( skills ) ) {
			setAttributes( { skills: childIds } );
		}
	}, [ JSON.stringify( childIds ) ] );
	useCptSync( {
		postType: 'skill_list',
		attributes,
		setAttributes,
		meta: { tagId, list_title: title, skill_items: JSON.stringify( childIds ), attributes: JSON.stringify( attributes ) },
	} );
	return (
		<div { ...useBlockProps( { className: 'np-skill-list-editor' } ) }>
			<TextControl label={ __( 'Überschrift', 'skill-list-block' ) } value={ title } onChange={ ( value ) => setAttributes( { title: value } ) } />
			<InnerBlocks allowedBlocks={ [ 'nextpress-block/skill-item' ] } />
		</div>
	);
}
