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

import { useEffect, useRef } from '@wordpress/element';
import { useDispatch } from '@wordpress/data';

/**
 * Testblock: legt beim Einfügen einen CPT-Eintrag an und hält dessen Meta-Felder aktuell.
 */
export const useCptSync = ( { postType, attributes, setAttributes, meta } ) => {
	const { saveEntityRecord } = useDispatch( 'core' );
	const creating = useRef( false );
	const { cptId } = attributes;
	const metaJson = JSON.stringify( meta );

	useEffect( () => {
		if ( cptId || creating.current ) {
			return;
		}
		creating.current = true;
		saveEntityRecord( 'postType', postType, { title: postType, status: 'publish', meta } ).then( ( post ) => {
			if ( post?.id ) {
				setAttributes( { cptId: post.id } );
			}
		} );
	}, [ cptId ] );

	useEffect( () => {
		if ( ! cptId ) {
			return;
		}
		const timer = setTimeout( () => saveEntityRecord( 'postType', postType, { id: cptId, meta } ), 500 );
		return () => clearTimeout( timer );
	}, [ cptId, metaJson ] );
};
