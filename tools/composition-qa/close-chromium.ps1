param([string]$Profile)
$ErrorActionPreference = 'Stop'
$target = [System.IO.Path]::GetFullPath($Profile)
if ((Split-Path -Leaf $target) -notin @('prepare-profile','render-profile')) { throw 'Not an owned export profile' }
$job = Split-Path -Parent $target
if (!(Test-Path -LiteralPath (Join-Path $job 'project.json'))) { throw 'Missing scoped project snapshot' }
$rows = @(Get-CimInstance Win32_Process)
$members = [System.Collections.Generic.HashSet[int]]::new()
foreach ($r in $rows) {
  if ($r.Name -in @('chrome.exe','msedge.exe') -and $r.CommandLine -and $r.CommandLine.Contains('--user-data-dir='+$target)) { [void]$members.Add([int]$r.ProcessId) }
}
do { $changed=$false;foreach($r in $rows){if($r.Name -in @('chrome.exe','msedge.exe') -and $members.Contains([int]$r.ParentProcessId) -and $members.Add([int]$r.ProcessId)){$changed=$true}} } while($changed)
foreach($id in $members){
  $before=$rows | Where-Object ProcessId -eq $id | Select-Object -First 1
  $current=Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  if($current -and $current.CreationDate -eq $before.CreationDate){ Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
}
