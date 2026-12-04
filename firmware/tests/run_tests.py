"""Run every test against one firmware file. Needs only Python 3, not pytest.

    python3 tests/run_tests.py firmware_1.0.2/code.py
    python3 tests/run_tests.py firmware_1.1.2/code.py
    python3 tests/run_tests.py firmware_2.1.0/code.py
    python3 tests/run_tests.py firmware_2.2.0/code.py
    python3 tests/run_tests.py firmware_2.3.0/code.py
    python3 tests/run_tests.py firmware_2.4.0/code.py
    python3 tests/run_tests.py firmware_2.5.0/code.py

Tests that do not apply to the file under test are reported as "not
applicable": features only firmware 1.1 has, when the file is a 1.0 firmware
or the Wi-Fi firmware (which keeps the 1.0 capture); what only a Bluetooth
link does, when the file is the Wi-Fi firmware; the Wi-Fi tests, when the
file is a Bluetooth firmware; the live tests, when the file is a Wi-Fi
firmware older than 2.2; the vitals tests, when it is older than 2.3; the
tests of the trigger that needs lasting spin, when it is older than 2.4; and
the tests of the fast recording, when it is older than 2.5.
"""
import importlib
import os
import sys
import traceback

MODULES = ("test_firmware", "test_fixtures", "test_hardening")
WIFI_MODULE = "test_wifi"
TRIGGER_MODULE = "test_trigger"     # a recording starts on spin that lasts: firmware 2.4 and later
FAST_MODULE = "test_fast"           # a fast recording of the throw, for its angles: firmware 2.5 and later
# What only a Bluetooth link does: advertising, 20-byte packets, commands split
# across writes, and lines pushed without being asked. Over Wi-Fi nothing is
# pushed: a waiting line is the answer to the next STATUS. test_wifi.py has the
# Wi-Fi form of each of these.
ONLY_BLUETOOTH = {
    "test_pod_advertises_while_nobody_is_connected",
    "test_unused_arm_expires_after_an_hour",
    "test_arm_timeout_is_pushed_without_being_asked",
    "test_command_split_across_two_writes_is_reassembled",
    "test_no_bluetooth_write_exceeds_20_bytes",
    "test_dump_row_count_matches_the_summary_and_ends_with_END",
    "test_summary_reports_peak_spin_in_rpm",
    "test_sampling_stays_on_the_10_ms_grid",
    "test_spin_at_the_gyro_limit_blanks_rpm_and_sets_the_flag",
    "test_ready_summary_arrives_without_being_asked",
    "test_interrupted_dump_leaves_the_capture_unsaved",
    "test_ready_summary_waiting_at_reconnect_arrives_once_the_phone_speaks",
    "test_sensor_error_while_recording_keeps_the_partial_capture",
    "test_sensor_error_while_armed_is_reported_on_status",
    "test_sensor_error_is_pushed_without_being_asked",
    "test_bench_leaves_a_ready_capture_alone",
    "test_pod_advertises_when_a_sensor_is_missing_at_power_up",
    "test_fault_waiting_at_power_up_arrives_once_the_phone_speaks",
    "test_pod_advertises_even_if_a_sensor_driver_hangs_at_power_up",
    "test_arm_timeout_while_out_of_range_is_reported_after_reconnect",
    "test_sensor_fault_reason_while_out_of_range_is_reported_after_reconnect",
    "test_unexpected_sensor_read_error_while_armed_is_reported",
    "test_failed_advertising_restart_is_tried_again",
    "test_stale_already_advertising_state_is_cleared",
    "test_failed_write_during_a_download_leaves_the_capture_unsaved",
    "test_an_unexpected_error_restarts_the_program_and_says_why_on_usb",
}
ONLY_IN_1_1 = {
    "test_bench_counts_three_sensor_reads_for_one_second",
    "test_bench_is_refused_while_armed",
    "test_bench_reports_a_sensor_fault",
    "test_arm_after_a_sensor_fault_during_bench_restarts_the_sensors",
    "test_dump_header_lists_twelve_columns",
    "test_dump_without_a_capture_is_refused",          # checks the 1.1 command list
    "test_every_row_has_twelve_fields",
    "test_imu_accelerometer_fills_the_last_three_columns",
    "test_imu_accelerometer_range_is_16_g",
    "test_info_reports_version_and_capture_layout",
    "test_recording_runs_ten_seconds_past_the_trigger",
    "test_summary_reports_the_achieved_sample_rate",
    "test_unknown_command_lists_the_commands",         # checks the 1.1 command list
    "test_fixture_header_is_the_header_the_firmware_sends",
    "test_fixture_rows_have_the_same_shape_as_real_rows",
    "test_fixture_status_has_the_same_fields_as_a_real_summary",
}


# Rows read while the throw is still being recorded: firmware 2.2 and later.
ONLY_LIVE = {
    "test_hello_says_the_pod_can_send_live_rows",
    "test_arm_live_arms_like_arm",
    "test_arm_live_over_an_unsaved_throw_warns_first",
    "test_peek_on_an_idle_pod_is_a_header_and_no_rows",
    "test_peek_while_armed_has_no_rows",
    "test_live_rows_are_answered_while_the_recording_is_still_running",
    "test_one_peek_carries_at_most_64_rows",
    "test_peek_from_a_row_number_carries_on_from_there",
    "test_peek_past_the_last_row_gives_no_rows",
    "test_peek_without_a_usable_row_number_starts_from_the_first_row",
    "test_live_rows_are_the_rows_the_download_gives",
    "test_live_rows_stay_in_order_after_a_long_armed_wait",
    "test_each_arm_gets_a_new_capture_number",
    "test_plain_arm_still_answers_nothing_while_recording",
    "test_status_during_a_live_recording_says_recording",
    "test_download_and_arm_are_refused_during_a_live_recording",
    "test_sampling_stays_on_the_10_ms_grid_while_the_page_peeks",
    "test_sampling_stays_on_the_grid_while_the_page_peeks_and_asks_status",
    "test_usb_command_during_a_live_recording_still_waits_for_the_end",
    "test_a_slow_network_step_during_a_live_recording_does_not_make_the_next_sample_late",
    "test_wifi_fault_during_a_live_recording_keeps_the_throw",
    "test_peek_sent_as_a_post_is_refused",
}


# Battery level and signal strength on request: firmware 2.3 and later.
ONLY_VITALS = {
    "test_hello_says_the_pod_can_report_vitals",
    "test_vitals_give_the_battery_in_volts_and_percent",
    "test_vitals_follow_the_battery_as_it_runs_down",
    "test_vitals_give_how_strongly_the_pod_hears_the_phone_that_asked",
    "test_vitals_use_the_only_phone_joined_when_its_address_is_not_known_yet",
    "test_vitals_leave_the_signal_out_when_it_cannot_be_told_which_phone_asked",
    "test_vitals_leave_the_signal_out_on_a_circuitpython_that_cannot_list_phones",
    "test_power_up_says_which_battery_gauge_was_found",
    "test_a_board_with_no_battery_gauge_says_so_and_leaves_the_battery_out",
    "test_a_board_with_the_older_gauge_is_named_and_not_read",
    "test_a_board_with_no_battery_gauge_still_records_a_throw",
    "test_a_failed_gauge_read_leaves_the_battery_out_and_the_next_one_brings_it_back",
    "test_the_gauge_is_read_at_most_every_five_seconds_however_often_the_page_asks",
    "test_the_gauge_is_never_read_while_the_pod_is_armed_or_recording",
    "test_sampling_stays_on_the_10_ms_grid_while_the_finder_asks_three_times_a_second",
    "test_the_bus_is_left_unlocked_after_every_gauge_read",
    "test_vitals_before_the_sensors_have_started_still_answer",
}


# One reading over 3 g starts a recording: firmware before 2.4. From 2.4 it
# takes spin that lasts, and test_trigger.py has the tests.
ONLY_KNOCK_TRIGGER = {
    "test_acceleration_over_3_g_triggers_a_capture",
}


def main(firmware):
    tests_dir = os.path.dirname(os.path.abspath(__file__))
    os.environ["DGT1_FIRMWARE"] = os.path.abspath(firmware)    # read by test_firmware.py at import
    sys.path.insert(0, tests_dir)
    with open(firmware) as handle:
        source = handle.read()
    is_wifi = "import wifi" in source
    is_1_1 = "imu_ax_g" in source          # the twelve-column, ten-second capture
    is_live = "/api/peek" in source        # answers with the rows so far while recording
    has_vitals = "/api/vitals" in source   # reports battery level and signal strength
    needs_spin = "TRIGGER_HOLD_NS" in source   # one knock no longer starts a recording
    has_fast = "/api/fast" in source       # keeps a fast recording of the throw
    passed, skipped, failed = [], [], []
    for module_name in (MODULES + ((WIFI_MODULE,) if is_wifi else ()) + ((TRIGGER_MODULE,) if needs_spin else ())
                        + ((FAST_MODULE,) if has_fast else ())):
        module = importlib.import_module(module_name)
        for name in sorted(vars(module)):
            test = getattr(module, name)
            if not name.startswith("test_") or getattr(test, "__module__", None) != module_name:
                continue
            # The first two lists name tests in the modules every firmware
            # shares. test_wifi.py has its own tests under some of the same
            # names, and those do apply to a Wi-Fi firmware.
            shared = module_name in MODULES
            if ((shared and name in ONLY_IN_1_1 and not is_1_1) or (shared and name in ONLY_BLUETOOTH and is_wifi)
                    or (name in ONLY_LIVE and not is_live) or (name in ONLY_VITALS and not has_vitals)
                    or (name in ONLY_KNOCK_TRIGGER and needs_spin)):
                skipped.append(name)
                continue
            try:
                test()
                passed.append(name)
            except BaseException as error:          # noqa: BLE001 - report every kind of failure
                if isinstance(error, KeyboardInterrupt):
                    raise
                last = traceback.extract_tb(error.__traceback__)[-1]
                text = str(error).strip()
                reason = text.splitlines()[0][:120] if text else "(no message)"
                failed.append((name, type(error).__name__, reason, last.name, last.lineno))
    for name, kind, reason, where, line in failed:
        print("FAIL  %s\n        %s: %s  (in %s, line %d)" % (name, kind, reason, where, line))
    summary = "%d passed, %d failed" % (len(passed), len(failed))
    if skipped:
        kind = "a 1.0 firmware"
        if is_wifi:
            kind = "the Wi-Fi firmware" if has_vitals else "Wi-Fi firmware before 2.3" if is_live else "Wi-Fi firmware before 2.2"
        summary += ", %d not applicable to %s" % (len(skipped), kind)
    print(summary)
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    sys.exit(main(sys.argv[1]))
