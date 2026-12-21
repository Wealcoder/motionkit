<?php
// Test helper, run as: wp eval-file state.php <command> [args...]. Prints one JSON value. Used only against the throwaway clean test site.
$cmd = $args[0] ?? '';
$out = null;

switch ($cmd) {
  case 'token':
    $out = \MotionKit\Auth\JwtTokenManager::generate(home_url('/'));
    break;

  case 'forged-token':
    // Same shape as a real token, signed with a secret the site does not hold.
    $enc = static function (string $d): string {
      return rtrim(strtr(base64_encode($d), '+/', '-_'), '=');
    };
    $head = $enc((string) wp_json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
    $body = $enc((string) wp_json_encode(['iss' => rtrim(home_url('/'), '/'), 'sub' => 'motionkit_editor', 'iat' => time(), 'exp' => time() + 600, 'site' => rtrim(home_url('/'), '/')]));
    $out = $head . '.' . $body . '.' . $enc(hash_hmac('sha256', $head . '.' . $body, 'not-the-site-secret', true));
    break;

  case 'get-option':
    $out = ['exists' => get_option($args[1], '__mk_absent__') !== '__mk_absent__', 'value' => get_option($args[1], null)];
    break;

  case 'set-option':
    update_option($args[1], json_decode($args[2], true));
    $out = true;
    break;

  case 'del-option':
    delete_option($args[1]);
    $out = true;
    break;

  case 'get-meta':
    $out = ['exists' => metadata_exists('post', (int) $args[1], $args[2]), 'value' => get_post_meta((int) $args[1], $args[2], true)];
    break;

  case 'set-meta':
    update_post_meta((int) $args[1], $args[2], wp_slash(json_decode($args[3], true)));
    $out = true;
    break;

  case 'del-meta':
    delete_post_meta((int) $args[1], $args[2]);
    $out = true;
    break;

  case 'page-id':
    $page = get_page_by_path('animated-test-page');
    $out = $page ? (int) $page->ID : 0;
    break;

  case 'connected':
    $out = \MotionKit\Auth\OAuthHandler::is_connected();
    break;

  case 'secret-hash':
    $out = md5((string) get_option('motionkit_jwt_secret', ''));
    break;

  case 'count-pg-rows':
    global $wpdb;
    $like = $wpdb->esc_like('motionkit_pg_') . '%';
    $out = (int) $wpdb->get_var($wpdb->prepare("SELECT COUNT(*) FROM {$wpdb->postmeta} WHERE meta_key LIKE %s", $like))
      + (int) $wpdb->get_var($wpdb->prepare("SELECT COUNT(*) FROM {$wpdb->options} WHERE option_name LIKE %s", $like));
    break;

  case 'count-motionkit-options':
    global $wpdb;
    $out = (int) $wpdb->get_var($wpdb->prepare("SELECT COUNT(*) FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like('motionkit_') . '%'));
    break;

  case 'editor-hosts':
    $out = \MotionKit\Common\EditorEndpoint::allowed_hosts();
    break;
}

echo 'MKJSON:' . wp_json_encode($out);
