param(
  [switch]$TrustCertificate
)

$ErrorActionPreference = "Stop"

$appRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$packageDir = Join-Path $appRoot "store-package"
$outDir = Join-Path $appRoot "store-package-local-test"
$publisherSubject = "CN=F964D2A4-98AD-42C3-B868-879C809C4A85"

if (-not (Test-Path $packageDir)) {
  throw "MSIX package directory not found: $packageDir. Run npm run store:pack:windows-msix first."
}

$packages = Get-ChildItem -Path $packageDir -Filter "*.msix" -File | Sort-Object LastWriteTime -Descending
if (-not $packages) {
  throw "No .msix package found in $packageDir. Run npm run store:pack:windows-msix first."
}

Remove-Item -Path $outDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -Path $outDir -ItemType Directory -Force | Out-Null

$windowsKitsRoot = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
$signtool = Get-ChildItem -Path $windowsKitsRoot -Recurse -Filter "signtool.exe" -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match "\\x64\\signtool\.exe$" } |
  Sort-Object FullName -Descending |
  Select-Object -First 1

if (-not $signtool) {
  throw "signtool.exe was not found under $windowsKitsRoot. Install the Windows SDK signing tools."
}

$cert = New-SelfSignedCertificate `
  -Type Custom `
  -Subject $publisherSubject `
  -KeyUsage DigitalSignature `
  -FriendlyName "grpsignal local MSIX test signing" `
  -CertStoreLocation "Cert:\CurrentUser\My" `
  -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")

$certificatePath = Join-Path $outDir "grpsignal-local-test-signing.cer"
Export-Certificate -Cert $cert -FilePath $certificatePath | Out-Null

if ($TrustCertificate) {
  Import-Certificate -FilePath $certificatePath -CertStoreLocation "Cert:\CurrentUser\TrustedPeople" | Out-Null
}

$signedPackages = @()
foreach ($package in $packages) {
  $signedName = "$($package.BaseName).local-test.msix"
  $signedPath = Join-Path $outDir $signedName
  Copy-Item -Path $package.FullName -Destination $signedPath -Force

  & $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $signedPath
  if ($LASTEXITCODE -ne 0) {
    throw "signtool failed for $signedName with exit code $LASTEXITCODE."
  }

  $signature = Get-AuthenticodeSignature -FilePath $signedPath
  if (-not $signature.SignerCertificate) {
    throw "Signed MSIX has no signer certificate: $signedName"
  }

  $signedPackages += Get-Item $signedPath
}

$shaFile = Join-Path $outDir "SHA256SUMS.txt"
Get-FileHash -Algorithm SHA256 -Path $signedPackages.FullName |
  ForEach-Object { "$($_.Hash.ToLowerInvariant())  $(Split-Path $_.Path -Leaf)" } |
  Set-Content -Path $shaFile -Encoding ascii

$installNote = @"
grpsignal Workspace Helper local Windows 11 test package

This folder contains a local-test-signed MSIX and the public certificate used
to sign it. It is only for sideload testing before Microsoft Store signing.

1. Verify the package checksum:
   Get-FileHash .\$($signedPackages[0].Name) -Algorithm SHA256

2. Trust the local test certificate for this Windows user:
   Import-Certificate -FilePath .\grpsignal-local-test-signing.cer -CertStoreLocation Cert:\CurrentUser\TrustedPeople

3. Install the package:
   Add-AppxPackage -Path .\$($signedPackages[0].Name)

4. Test the activation protocol:
   Start-Process "grpsignal://activate?ticket=gst_invalid_local_test_ticket"

Expected protocol-test result: Helper opens/focuses and shows an activation
failure for the fake ticket, without crashing.
"@

Set-Content -Path (Join-Path $outDir "INSTALL-LOCAL-TEST.txt") -Value $installNote -Encoding ascii

Write-Host "Created local-test signed MSIX package(s):"
$signedPackages | ForEach-Object { Write-Host " - $($_.FullName)" }
Write-Host "Exported certificate: $certificatePath"
