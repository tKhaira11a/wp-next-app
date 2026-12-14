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

/**
 * Einstellungen: "Verbindung testen". Schickt die aktuellen (auch ungespeicherten)
 * Formularwerte an /nextpress-vibe/v1/settings/test und zeigt das Ergebnis.
 * Der gespeicherte API-Key verlässt den Server dabei nie Richtung Browser.
 */
( function () {
	const { __, sprintf } = wp.i18n;
	const form = document.getElementById( 'npvc-settings-form' );
	const button = document.getElementById( 'npvc-test-connection' );
	const output = document.getElementById( 'npvc-test-result' );
	if ( ! form || ! button || ! output ) {
		return;
	}

	const field = ( key ) => {
		const el = form.querySelector( '[name="npvc_settings[' + key + ']"]' );
		return el ? el.value.trim() : '';
	};

	const line = ( check, label ) => {
		const item = document.createElement( 'li' );
		item.className =
			'npvc-settings__check ' +
			( check.ok ? 'npvc-settings__check--ok' : 'npvc-settings__check--error' );
		const head = document.createElement( 'strong' );
		head.textContent = label + ( check.model ? ' (' + check.model + ')' : '' ) + ': ';
		item.append( head, document.createTextNode( check.message ) );
		if ( check.detail ) {
			const detail = document.createElement( 'div' );
			detail.className = 'npvc-settings__detail';
			detail.textContent = check.detail;
			item.append( detail );
		}
		return item;
	};

	const show = ( nodes, state ) => {
		output.className = 'npvc-settings__result npvc-settings__result--' + state;
		output.replaceChildren( ...nodes );
	};

	button.addEventListener( 'click', async () => {
		button.disabled = true;
		const waiting = document.createElement( 'p' );
		waiting.textContent = __( 'Teste Verbindung … bei lokalen Modellen kann der erste Aufruf einige Minuten dauern, weil das Modell geladen wird.', 'nextpress-vibe-coder' );
		show( [ waiting ], 'pending' );

		try {
			const result = await wp.apiFetch( {
				path: '/nextpress-vibe/v1/settings/test',
				method: 'POST',
				data: {
					provider_type: field( 'provider_type' ),
					base_url: field( 'base_url' ),
					model: field( 'model' ),
					vision_model: field( 'vision_model' ),
					thinking: field( 'thinking' ),
					api_key: field( 'api_key' ),
				},
			} );

			const list = document.createElement( 'ul' );
			list.append( line( result.toolCalling, __( 'Tool-Calling', 'nextpress-vibe-coder' ) ) );
			if ( result.vision ) {
				list.append( line( result.vision, __( 'Bild-Input', 'nextpress-vibe-coder' ) ) );
			}
			const summary = document.createElement( 'p' );
			summary.textContent = result.ok
				? __( 'Verbindung erfolgreich.', 'nextpress-vibe-coder' )
				: __( 'Verbindungstest fehlgeschlagen.', 'nextpress-vibe-coder' );
			const nodes = [ summary, list ];
			if ( result.coldStart && result.ok ) {
				const cold = document.createElement( 'p' );
				cold.textContent = sprintf(
					/* translators: %d: Sekunden */
					__( 'Das Modell war noch nicht geladen; der Test hat deshalb %d s gedauert. Weitere Anfragen sind schneller, solange das Modell im Speicher bleibt.', 'nextpress-vibe-coder' ),
					Math.round( result.latencyMs / 1000 )
				);
				nodes.push( cold );
			}
			if ( result.keyUsed === 'withheld' ) {
				const hint = document.createElement( 'p' );
				hint.textContent = __(
					'Hinweis: Provider oder Basis-URL weichen von den gespeicherten Werten ab. Der gespeicherte API-Key wurde deshalb nicht mitgeschickt. Key neu eingeben oder zuerst speichern.',
					'nextpress-vibe-coder'
				);
				nodes.push( hint );
			}
			show( nodes, result.ok ? 'ok' : 'error' );
		} catch ( error ) {
			const message = document.createElement( 'p' );
			message.textContent =
				( error && error.message ) || __( 'Unbekannter Fehler.', 'nextpress-vibe-coder' );
			show( [ message ], 'error' );
		} finally {
			button.disabled = false;
		}
	} );
} )();
