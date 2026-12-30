#Requires -Version 5.1
param(
    [Parameter(Mandatory)][long]$Handle,
    [Parameter(Mandatory)][string]$Heading
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationTypes,UIAutomationClient
$window = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Handle)
if ($window.Current.ClassName -ne 'wailsWindow') { throw 'Unexpected desktop window class' }
$condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Heading)
$deadline = [DateTime]::UtcNow.AddSeconds(30)
do {
    $welcome = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($null -ne $welcome) { exit 0 }
    Start-Sleep -Milliseconds 300
} while ([DateTime]::UtcNow -lt $deadline)
throw 'The signed-out welcome screen was not rendered'
