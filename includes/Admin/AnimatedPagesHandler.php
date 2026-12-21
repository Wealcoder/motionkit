<?php

namespace MotionKit\Admin;

use MotionKit\Helpers\Helper;

/**
 * MotionKit WordPress Plugin — requests behind the Animated Pages tab.
 *
 * The tab lists every page, term and page slot that carries animation data and
 * removes that data: one page at a time, or all of it. Everything it touches is
 * stored on this site, so it works with or without a MotionKit account.
 *
 * The reads and deletes themselves live in AnimationsDataHandler; this class is
 * only the three requests the tab's script sends.
 *
 * @package MotionKit
 * @since 2.1.7
 */

// Prevent direct access
if (!defined('ABSPATH')) {
  exit;
}

final class AnimatedPagesHandler
{
  private const ROWS_PER_PAGE = 20;
  private const DELETE_BATCH = 50;

  /**
   * @var AnimationsDataHandler
   */
  private $data;

  public function __construct(AnimationsDataHandler $data)
  {
    $this->data = $data;
  }

  public function init(): void
  {
    add_action('admin_init', [$this, 'handle_delete_one']);
    add_action('wp_ajax_motionkit_tools_list', [$this, 'ajax_list']);
    add_action('wp_ajax_motionkit_tools_bulk_delete', [$this, 'ajax_delete_all']);
  }

  // The MotionKit with GSAP add-on registers handlers for these same three requests. When it is active it answers them, and this plugin stands down so no request is answered twice. Decided per request, not at init, so plugin load order cannot change the answer.
  private function addon_answers(): bool
  {
    return class_exists('\MotionKitConnector\Admin\AnimationDataTools');
  }

  /**
   * The "Delete data" button on one row: a form POST back to the tab.
   *
   * @return void
   */
  public function handle_delete_one(): void
  {
    if (!isset($_POST['motionkit_tools_action']) || $this->addon_answers()) {
      return;
    }
    if (!current_user_can('manage_options')) {
      return;
    }

    $nonce = isset($_POST['_wpnonce']) ? sanitize_text_field(wp_unslash($_POST['_wpnonce'])) : '';
    if (!wp_verify_nonce($nonce, 'motionkit_tools_nonce')) {
      wp_safe_redirect($this->tab_url(['error' => 'nonce_failed']));
      exit;
    }

    if (sanitize_key(wp_unslash($_POST['motionkit_tools_action'])) !== 'delete_one') {
      return;
    }

    $store_type = isset($_POST['store_type']) ? sanitize_key(wp_unslash($_POST['store_type'])) : '';
    $option = isset($_POST['option_key']) ? sanitize_text_field(wp_unslash($_POST['option_key'])) : '';
    $id = isset($_POST['object_id']) ? absint(wp_unslash($_POST['object_id'])) : 0;

    // delete_page_data() accepts a page's own key and nothing else, so a crafted form cannot reach another option or meta key.
    $this->data->delete_page_data($store_type, $option, $id);

    wp_safe_redirect($this->tab_url(['tools_deleted' => 1]));
    exit;
  }

  /**
   * AJAX: one page of rows for the table.
   *
   * @return void
   */
  public function ajax_list(): void
  {
    if ($this->addon_answers()) {
      return;
    }
    if (!current_user_can('manage_options')) {
      wp_send_json_error(['message' => 'Unauthorized'], 403);
    }
    check_ajax_referer('motionkit_tools_ajax', 'nonce');

    $search = isset($_POST['search']) ? sanitize_text_field(wp_unslash($_POST['search'])) : '';
    $page = isset($_POST['page']) ? max(1, absint(wp_unslash($_POST['page']))) : 1;

    $records = $this->data->page_records($search);
    $total = count($records);
    $rows = array_slice($records, ($page - 1) * self::ROWS_PER_PAGE, self::ROWS_PER_PAGE);

    foreach ($rows as $index => $row) {
      // Where "Edit in editor" goes: the editor on a connected site, the connect step on one that is not.
      $rows[$index]['edit_url'] = $row['permalink'] !== '' ? Helper::editor_launch_url($row['permalink']) : null;
    }

    wp_send_json_success([
      'rows'        => $rows,
      'page'        => $page,
      'per_page'    => self::ROWS_PER_PAGE,
      'total'       => $total,
      'total_pages' => max(1, (int) ceil($total / self::ROWS_PER_PAGE)),
    ]);
  }

  /**
   * AJAX: one step of "Delete All Animation Data". The script keeps asking until the answer says done.
   *
   * @return void
   */
  public function ajax_delete_all(): void
  {
    if ($this->addon_answers()) {
      return;
    }
    if (!current_user_can('manage_options')) {
      wp_send_json_error(['message' => 'Unauthorized'], 403);
    }
    check_ajax_referer('motionkit_tools_ajax', 'nonce');

    $first = !empty($_POST['first']);

    wp_send_json_success($this->data->delete_all_step($first, self::DELETE_BATCH));
  }

  /**
   * The Animated Pages tab, with a result flag for its notice.
   *
   * @param array $flags Query arguments the notice reads.
   * @return string
   */
  private function tab_url(array $flags): string
  {
    return add_query_arg(
      array_merge(
        ['page' => 'motionkit-connect', 'tab' => 'tools'],
        $flags,
        ['_wpnonce' => wp_create_nonce('motionkit_notice')]
      ),
      admin_url('admin.php')
    );
  }
}
