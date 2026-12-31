$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$Host.UI.RawUI.WindowTitle='Relay | Local MySQL setup'
Write-Host 'Create relay_db and relay_qa on this computer. The root password is used once and never saved.'
$pass=Read-Host 'MySQL root password (hidden)' -AsSecureString
$OutputEncoding=[System.Text.UTF8Encoding]::new($false)
([System.Net.NetworkCredential]::new('', $pass)).Password | node --input-type=module -e 'import {prepare} from "./mysql.js"; import {readFileSync} from "node:fs"; try{await prepare(readFileSync(0,"utf8").replace(/\r?\n$/,""));console.log("Ready")}catch(e){console.error(e.code||e.name);process.exitCode=1}' *> "$env:TEMP\relay-setup-status.txt"
Get-Content "$env:TEMP\relay-setup-status.txt"
Start-Sleep -Seconds 3
