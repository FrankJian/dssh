# Read-only Windows PowerShell 5.1 diagnostic. No registry/config/cache writes.
# Does not send a notification, request permissions, or restart a service.
$ErrorActionPreference = 'Stop'
$appId = 'com.dssh.desktop'
Write-Output 'Duo SSH notification diagnostic (read-only)'
Write-Output ('Windows version: ' + [Environment]::OSVersion.Version.ToString())
Write-Output ('PowerShell version: ' + $PSVersionTable.PSVersion.ToString())
Write-Output ('AppUserModelID: ' + $appId)
$registered = Test-Path ('Registry::HKEY_CURRENT_USER\Software\Classes\AppUserModelId\' + $appId)
Write-Output ('Per-user identity registration exists: ' + $registered)
if (Get-Command Get-StartApps -ErrorAction SilentlyContinue) {
    $startApp = @(Get-StartApps | Where-Object { $_.AppID -eq $appId })
    Write-Output ('Matching Start menu app exists: ' + ($startApp.Count -gt 0))
}
$stage = 'load WinRT notification runtime'
try {
    $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $stage = 'create notification identity'
    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
    $stage = 'query notification setting'
    # PowerShell's property adapter can swallow a WinRT getter exception and
    # return null, replacing the real HRESULT with a subsequent null error.
    Write-Output ('Notification setting: ' + $notifier.get_Setting().ToString())
} catch {
    $failure = $_.Exception
    while ($null -ne $failure.InnerException) { $failure = $failure.InnerException }
    $code = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$failure.HResult), 0)
    Write-Output ('Failed stage: ' + $stage)
    Write-Output ('HRESULT: 0x{0:X8}' -f $code)
    # Do not dump Exception.ToString(): it can include local paths or other data.
}
