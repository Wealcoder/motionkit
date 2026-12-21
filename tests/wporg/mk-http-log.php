<?php
// Test-site only: writes the URL of every request WordPress tries to send, so a test can prove which hosts the site contacts. Changes nothing about the request.
add_filter('pre_http_request', static function ($pre, $args, $url) {
  file_put_contents(WP_CONTENT_DIR . '/mk-http-log.txt', $url . "\n", FILE_APPEND);
  return $pre;
}, 1, 3);
