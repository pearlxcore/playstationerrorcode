# Baseline CSV audit

- **csv_path**: Error_Code.csv
- **sha256**: DCDA240CD0CEF9FA794989B8A0076964F113D0C1ED46BD345B3CBBF379E175A9
- **size_bytes**: 117935
- **header**: ['Error code', 'Name', 'Remarks']
- **physical_lines**: 1603
- **logical_records**: 1601
- **distinct_codes**: 1597
## families
- `CE`: 1206
- `E`: 25
- `NP`: 22
- `NW`: 228
- `SU`: 23
- `WC`: 19
- `WS`: 38
- `WV`: 40

- **blank_remarks**: 27
## malformed_labels (0)

## duplicate_code_occurrences
- `CE-30035-1`: 2
- `NW-31175-7`: 2
- `NW-31185-8`: 2
- `WS-37504-9`: 2

## codes_with_multiple_names
- `CE-30035-1`: ['SCE_KERNEL_ERROR_EAGAIN', 'SCE_KERNEL_ERROR_EWOULDBLOCK']
- `NW-31175-7`: ['SCE_NET_ERROR_EAGAIN', 'SCE_NET_ERROR_EWOULDBLOCK']
- `NW-31185-8`: ['SCE_NET_ERROR_ENOTSUP', 'SCE_NET_ERROR_EOPNOTSUPP']

## tail_last_3_lines
```
"WS-37504-9","SCE_NP_WEBAPI_SERVER_ERROR_HTTP_STATUS_CODE_503_SERVICE_UNAVAILABLE","PSN is undergoing maintenance // PSN is undergoing maintenance. Please try again later. You can check the status of the PSN here."
```
```
"SU-30746-0","","Could not find file required for system software update. Turn off your PS4 system. Once all lights on your PS4 are off, hold down the power button until you hear 2 beeps: one immediately and one after 7 seconds. Your PS4 will now boot in Safe Mode. Connect your DS4 controller using a USB cable and press the PS button. Select option 3: ""Update System Software"" and then ""Update using Internet"".
```
```
NP-36006-5;;"
```

