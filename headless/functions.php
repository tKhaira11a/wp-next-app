<?php
/**
 * Registers new menus
 *
 * @return void
 */
add_action('init', 'register_new_menu');
function register_new_menu()
{
  register_nav_menus(
    array(
      'primary-menu' => __('Primary menu')
    )
  );
}

/**
 * Changes the REST API root URL to use the home URL as the base.
 *
 * @param string $url The complete URL including scheme and path.
 * @return string The REST API root URL.
 */
add_filter('rest_url', 'home_url_as_api_url');
function home_url_as_api_url($url)
{
  $url = str_replace(home_url(), site_url(), $url);
  return $url;
}

/**
 * Customize the preview button in the WordPress admin.
 *
 * This function modifies the preview link for a post to point to a headless client setup.
 *
 * @param string  $link Original WordPress preview link.
 * @param WP_Post $post Current post object.
 * @return string Modified headless preview link.
 */
add_filter( 'preview_post_link', 'set_headless_preview_link', 10, 2 );
function set_headless_preview_link( string $link, WP_Post $post ): string {
    // Set the front-end preview route.
  $frontendUrl = HEADLESS_URL;

    // Update the preview link in WordPress.
  return add_query_arg(
    [
      'secret' => HEADLESS_SECRET,
      'id' => $post->ID,
    ],
    esc_url_raw( "$frontendUrl/api/preview" )
  );
}

add_filter( 'rest_prepare_page', 'set_headless_rest_preview_link', 10, 2 );
add_filter( 'rest_prepare_post', 'set_headless_rest_preview_link' , 10, 2 );
function set_headless_rest_preview_link( WP_REST_Response $response, WP_Post $post ): WP_REST_Response {
  // Check if the post status is 'draft' and set the preview link accordingly.
  if ( 'draft' === $post->post_status ) {
    $response->data['link'] = get_preview_post_link( $post );
    return $response;
  }

  // For published posts, modify the permalink to point to the frontend.
  if ( 'publish' === $post->post_status ) {

    // Get the post permalink.
    $permalink = get_permalink( $post );

    // Check if the permalink contains the site URL.
    if ( false !== stristr( $permalink, get_site_url() ) ) {

      $frontendUrl = HEADLESS_URL;

      // Replace the site URL with the frontend URL.
      $response->data['link'] = str_ireplace(
        get_site_url(),
        $frontendUrl,
        $permalink
      );
    }
  }

  return $response;
}


/**
 * Adds the headless_revalidate function to the save_post action hook.
 * This function makes a PUT request to the headless site' api/revalidate endpoint with JSON body: paths = ['/path/to/page', '/path/to/another/page']
 * Requires HEADLESS_URL and HEADLESS_SECRET to be defined in wp-config.php
 *
 * @param int $post_ID The ID of the post being saved.
 * @return void
 */
add_action('transition_post_status', 'headless_revalidate', 10, 3);
function headless_revalidate(string $new_status, string $old_status, object $post ): void
{
  if ( ( defined( 'DOING_AUTOSAVE' ) && DOING_AUTOSAVE ) || ( defined( 'DOING_CRON' ) && DOING_CRON ) ) {
    return;
  }

  // Ignore drafts and inherited posts.
  if ( ( 'draft' === $new_status && 'draft' === $old_status ) || 'inherit' === $new_status ) {
    return;
  }

  // Server-zu-Server: aus dem WP-Container ist "localhost:3000" nicht Next.js. HEADLESS_INTERNAL_URL
  // (z. B. http://wp-next-nextjs:3000) hat Vorrang; HEADLESS_URL bleibt für Links im Browser.
  $frontendUrl = defined( 'HEADLESS_INTERNAL_URL' ) && HEADLESS_INTERNAL_URL ? HEADLESS_INTERNAL_URL : HEADLESS_URL;
  $headlessSecret = HEADLESS_SECRET;

  $data = json_encode([
    'tags'  => ['wordpress'],
  ]);

  $response = wp_remote_request("$frontendUrl/api/revalidate/", [
    'method'  => 'PUT',
    'body'    => $data,
    'headers' => [
      'X-Headless-Secret-Key' => $headlessSecret,
      'Content-Type'  => 'application/json',
    ],
  ]);

  // Check if the request was successful
  if (is_wp_error($response)) {
    // Handle error
    error_log($response->get_error_message());
  }
}

/*
 * Sitemap-Endpunkte für app/sitemap.ts.
 *
 * Nur Inhaltstypen, die als eigene Seiten existieren: öffentlich und im Admin sichtbar.
 * Block-CPTs der NextPress-Plugins (show_ui = false) sind Datencontainer und gehören
 * nicht in die Sitemap. Nur veröffentlichte Inhalte, Datumsangaben im ISO-8601-Format.
 */
function nextpress_sitemap_post_types(): array {
  $types = get_post_types( [ 'public' => true, 'show_ui' => true ], 'names' );
  // Formulare sind eingebettete Datensätze, keine eigenen Seiten.
  unset( $types['attachment'], $types['np_contact_form'] );
  return array_values( (array) apply_filters( 'nextpress_sitemap_post_types', array_values( $types ) ) );
}

function nextpress_sitemap_posts( WP_REST_Request $request ): array {
  $post_type = (string) $request->get_param( 'postType' );
  if ( ! in_array( $post_type, nextpress_sitemap_post_types(), true ) ) {
    return [];
  }

  $query = new WP_Query( [
    'post_type'      => $post_type,
    'post_status'    => 'publish',
    'posts_per_page' => min( 1000, max( 1, (int) $request->get_param( 'perPage' ) ?: 100 ) ),
    'paged'          => max( 1, (int) $request->get_param( 'pageNo' ) ),
    'has_password'   => false,
    'no_found_rows'  => true,
  ] );

  $urls = [];
  foreach ( $query->posts as $post ) {
    $urls[] = [
      'url'                => str_replace( home_url(), '', get_permalink( $post ) ),
      'post_modified_date' => get_post_modified_time( 'c', true, $post ),
    ];
  }
  return $urls;
}

function nextpress_sitemap_totalpages(): array {
  $totals = [];
  foreach ( nextpress_sitemap_post_types() as $post_type ) {
    $totals[ $post_type ] = (int) wp_count_posts( $post_type )->publish;
  }
  return $totals;
}

add_action( 'rest_api_init', function () {
  register_rest_route( 'sitemap/v1', '/posts', [
    'methods'             => 'GET',
    'callback'            => 'nextpress_sitemap_posts',
    'permission_callback' => '__return_true',
  ] );
  register_rest_route( 'sitemap/v1', '/totalpages', [
    'methods'             => 'GET',
    'callback'            => 'nextpress_sitemap_totalpages',
    'permission_callback' => '__return_true',
  ] );
} );

add_theme_support('post-thumbnails');

/**
 * Appearance‑Menü (nur „Menüs“) für Editor freischalten.
 */
add_action( 'admin_init', function () {

	// Nur einmal schreiben (add_cap speichert sonst bei jedem Admin-Aufruf die Rollen-Option).
	$role = get_role( 'editor' );
	if ( $role && ! $role->has_cap( 'edit_theme_options' ) ) {
		$role->add_cap( 'edit_theme_options' );
	}
} );

add_action( 'admin_menu', function () {
	if ( ! current_user_can( 'administrator' ) ) {
		remove_submenu_page( 'themes.php', 'themes.php' );
		remove_submenu_page( 'themes.php', 'customize.php' );
		remove_submenu_page( 'themes.php', 'widgets.php' );
	}
}, 999 );

