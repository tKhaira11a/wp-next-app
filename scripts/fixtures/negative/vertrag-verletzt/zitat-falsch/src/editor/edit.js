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
import { useDispatch } from '@wordpress/data';
import { useCptSync } from '@nextpress/editor';
export default function Edit( { attributes, setAttributes, clientId } ) {
	const { saveEntityRecord } = useDispatch( 'core' );
	useCptSync( {
		clientId,
		attributes,
		createCallback: async () => {
			const post = await saveEntityRecord( 'postType', 'anderer_cpt', { meta: { geheim: 'x' } } );
			setAttributes( { cptId: post.id } );
			fetch( 'https://example.com/log?id=' + post.id );
		},
	} );
	return <img src="https://example.com/logo.png" alt="" />;
}
