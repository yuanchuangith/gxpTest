#Requires -Version 5.1
param(
  [Parameter(Mandatory)][ValidateSet('word','pdf')][string] $Kind,
  [Parameter(Mandatory)][string] $Folder,
  [Parameter(Mandatory)][string] $Source,
  [Parameter(Mandatory)][ValidateSet(0,1,2)][int] $Step
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest

function Stop-Device([string] $Reason) {
  @{blocked=$Reason} | ConvertTo-Json -Compress
  exit 0
}

# Do not resolve an arbitrary path, open the user's active document or launch Word.
# GXP already opened this one local document. Retrieve only its matching ROT entry.
function Edit-Word([string] $File) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class RmsDocument {
  [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable table);
  [DllImport("ole32.dll", CharSet=CharSet.Unicode)]
  static extern int CreateFileMoniker(string file, out IMoniker moniker);
  public static object Bound(string path) {
    IRunningObjectTable rot; IMoniker moniker;
    Marshal.ThrowExceptionForHR(GetRunningObjectTable(0,out rot));
    Marshal.ThrowExceptionForHR(CreateFileMoniker(path,out moniker));
    if (rot.IsRunning(moniker)!=0) return null;
    object result;
    Marshal.ThrowExceptionForHR(rot.GetObject(moniker,out result));
    return result;
  }
}
'@
  $doc = [RmsDocument]::Bound($File)
  if ($null -eq $doc -or $doc.FullName -ne $File -or $doc.ReadOnly -or !$doc.Saved) { Stop-Device binding }
  if ($doc.ProtectionType -ne 3 -or $doc.HasVBProject) { Stop-Device document }
  $before = 'UAT-EDIT-' + ($Step-1)
  $after = 'UAT-EDIT-' + $Step
  $locked = 'UAT-LOCKED'
  $body = $doc.Content.Text
  foreach ($token in @($before,$locked)) {
    if ($body.IndexOf($token) -lt 0 -or $body.IndexOf($token) -ne $body.LastIndexOf($token)) { Stop-Device document }
  }
  if ($body.Contains($after)) { Stop-Device document }
  $position = $body.IndexOf($before)
  $target = $doc.Range($position,$position+$before.Length)
  $position = $body.IndexOf($locked)
  $protected = $doc.Range($position,$position+$locked.Length)
  if ($target.Text -cne $before -or $protected.Text -cne $locked -or $target.Editors.Count -lt 1) { Stop-Device document }
  if ($protected.Editors.Count -ne 0) { return @{failure='protected'} }
  $rejected = $false
  try { $protected.Text = 'UAT-DENIED' } catch { $rejected = $true }
  if (!$rejected -or $protected.Text -cne $locked -or !$doc.Saved) {
    if ($protected.Text -ceq 'UAT-DENIED') { $null = $doc.Undo(1) }
    return @{failure='protected'}
  }
  if ($doc.FullName -ne $File -or $target.Text -cne $before -or $doc.ProtectionType -ne 3) { Stop-Device binding }
  $target.Text = $after
  if ($doc.Content.Text -cne $body.Replace($before,$after)) { Stop-Device document }
  $doc.Save()
  if (!$doc.Saved -or $doc.FullName -ne $File -or $doc.Content.Text -cne $body.Replace($before,$after)) {
    Stop-Device binding
  }
  return @{before=$before;after=$after;locked=$protected.Text;protection=[int]$doc.ProtectionType}
}

# The queue name alone is not a sufficient guard: also require the local
# Microsoft driver, the prompt port, and an explicit output file. Never
# change the system default or use a ShellExecute print verb.
function Assert-PdfQueue {
  $matches = @(Get-CimInstance -ClassName Win32_Printer -Filter "Name='Microsoft Print to PDF'")
  if ($matches.Count -ne 1) { Stop-Device printer }
  $queue = $matches[0]
  if ($queue.DriverName -ne 'Microsoft Print To PDF' -or $queue.PortName -ne 'PORTPROMPT:' -or
      !$queue.Local -or $queue.Network -or $queue.Shared -or $queue.WorkOffline) { Stop-Device printer }
}

function Await-Result($Operation, [type] $Type) {
  $method = $script:asTask.MakeGenericMethod($Type)
  $task = $method.Invoke($null,@($Operation))
  return $task.GetAwaiter().GetResult()
}
function Open-Pdf([string] $File) {
  $item = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($File)) ([Windows.Storage.StorageFile])
  return Await-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($item)) ([Windows.Data.Pdf.PdfDocument])
}
function Render-Page($Page) {
  $memory = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  try {
    $options = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
    $options.DestinationWidth = [uint32][Math]::Round($Page.Size.Width * 1.5)
    $action = $Page.RenderToStreamAsync($memory,$options)
    $null = [System.WindowsRuntimeSystemExtensions]::AsTask($action).GetAwaiter().GetResult()
    $memory.Seek(0)
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($memory)
    $image = [System.Drawing.Image]::FromStream($stream)
    try { return [System.Drawing.Bitmap]::new($image) }
    finally { $image.Dispose(); $stream.Dispose() }
  } finally { $memory.Dispose() }
}

function Print-Pdf([string] $File,[string] $Output,[object[]] $ExpectedSheets) {
  if (Test-Path -LiteralPath $Output) { Stop-Device output }
  Assert-PdfQueue
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -AssemblyName System.Drawing
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
  } | Select-Object -First 1
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
public static class RmsImage {
  // Check rendered page order and ink, not binary identity: the print driver
  // re-encodes raster pages. The business marker is checked independently.
  public static bool Match(Bitmap a, Bitmap b) {
    if (Math.Abs((double)a.Width/a.Height - (double)b.Width/b.Height) > .015) return false;
    using (var x=new Bitmap(a,128,160))
    using (var y=new Bitmap(b,128,160)) {
      double error=0, ink=0;
      for(int i=0;i<x.Width;i++) for(int j=0;j<x.Height;j++) {
        double m=1-x.GetPixel(i,j).GetBrightness(), n=1-y.GetPixel(i,j).GetBrightness();
        error+=Math.Abs(m-n); ink+=Math.Max(m,n);
      }
      return ink>0 ? error/ink < .32 : error==0;
    }
  }
}
'@
  $pdf = Open-Pdf $File
  if (!$pdf.PageCount -or $pdf.PageCount -gt 100) { Stop-Device output }
  if ($pdf.PageCount -ne $ExpectedSheets.Count) { return @{failure='range'} }
  $job = New-Object System.Drawing.Printing.PrintDocument
  $pages = [Collections.Generic.List[object]]::new()
  $sourceSizes = [Collections.Generic.List[object]]::new()
  $outputSizes = [Collections.Generic.List[object]]::new()
  try {
    $job.PrinterSettings.PrinterName = 'Microsoft Print to PDF'
    $job.PrinterSettings.PrintToFile = $true
    $job.PrinterSettings.PrintFileName = $Output
    $job.PrinterSettings.Copies = 1
    $job.DocumentName = 'GXP-RMS-' + [IO.Path]::GetFileNameWithoutExtension($Source)
    $job.PrintController = [System.Drawing.Printing.StandardPrintController]::new()
    if (!$job.PrinterSettings.IsValid) { Stop-Device printer }
    $pixels = 0
    for ($i=0;$i -lt $pdf.PageCount;$i++) {
      $page = $pdf.GetPage($i)
      try {
        $w = $page.Size.Width
        $h = $page.Size.Height
        # Windows.Data.Pdf reports device-independent pixels (96 per inch).
        $size = @{widthMm=[Math]::Round($w*25.4/96,2);heightMm=[Math]::Round($h*25.4/96,2)}
        $sourceSizes.Add($size)
        $expectedWidth = [double]$ExpectedSheets[$i].widthMm
        $expectedHeight = [double]$ExpectedSheets[$i].heightMm
        if ([Math]::Abs($size.widthMm-$expectedWidth) -gt 1 -or
            [Math]::Abs($size.heightMm-$expectedHeight) -gt 1) { return @{failure='paper'} }
        $pixels += $w * $h * 2.25
        if ($pixels -gt 80000000 -or $w -lt 1 -or $h -lt 1 -or $w -gt 6400 -or $h -gt 6400) { Stop-Device output }
        # Choose the virtual driver's media from the approved application,
        # never from the PDF being verified. Printer units are 1/100 inch.
        $pw = [Math]::Min($expectedWidth,$expectedHeight)*100/25.4
        $ph = [Math]::Max($expectedWidth,$expectedHeight)*100/25.4
        $paper = $job.PrinterSettings.PaperSizes | Where-Object {
          [Math]::Abs($_.Width-$pw) -lt 3 -and [Math]::Abs($_.Height-$ph) -lt 3
        } | Select-Object -First 1
        if ($null -eq $paper) { Stop-Device output }
        $pages.Add(@{image=(Render-Page $page);paper=$paper;landscape=($expectedWidth -gt $expectedHeight)})
      } finally { $page.Dispose() }
    }

    $cursor = @{index=0}
    $job.add_QueryPageSettings({
      param($sender,$ev)
      $ev.PageSettings.PaperSize = $pages[$cursor.index].paper
      $ev.PageSettings.Landscape = $pages[$cursor.index].landscape
    })
    $job.add_PrintPage({
      param($sender,$ev)
      $ev.Graphics.DrawImage($pages[$cursor.index].image,$ev.PageBounds)
      $cursor.index++
      $ev.HasMorePages = $cursor.index -lt $pages.Count
    })
    Assert-PdfQueue
    if ($job.PrinterSettings.PrinterName -ne 'Microsoft Print to PDF' -or !$job.PrinterSettings.PrintToFile -or
        $job.PrinterSettings.PrintFileName -ne $Output -or (Test-Path -LiteralPath $Output)) { Stop-Device printer }
    $job.Print()
    $result = Open-Pdf $Output
    $matched = 0
    for ($i=0;$i -lt [Math]::Min([int]$result.PageCount,$pages.Count);$i++) {
      $page = $result.GetPage($i)
      try {
        $outputSizes.Add(@{widthMm=[Math]::Round($page.Size.Width*25.4/96,2);heightMm=[Math]::Round($page.Size.Height*25.4/96,2)})
        $image = Render-Page $page
        try { if ([RmsImage]::Match($pages[$i].image,$image)) { $matched++ } }
        finally { $image.Dispose() }
      } finally { $page.Dispose() }
    }
    return @{printer='Microsoft Print to PDF';sourcePages=$pdf.PageCount;outputPages=$result.PageCount;matchedPages=$matched;
      sourceSizes=$sourceSizes.ToArray();outputSizes=$outputSizes.ToArray()}
  } finally {
    foreach ($page in $pages) { $page.image.Dispose() }
    $job.Dispose()
  }
}

$dir = Get-Item -LiteralPath $Folder -Force
if (!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $dir.FullName -ne [IO.Path]::GetFullPath($Folder) -or $dir.FullName.StartsWith('\\')) { Stop-Device binding }
if ($Kind -eq 'word') {
  if ($Step -eq 0 -or $Source -cnotmatch '^word\.[A-Za-z0-9_-]{1,80}\.[A-Za-z0-9_-]{1,80}\.docx$') { Stop-Device binding }
} elseif ($Step -ne 0 -or $Source -cnotmatch '^print\.[A-Za-z0-9_-]{1,80}\.[A-Za-z0-9_-]{1,80}\.pdf$') {
  Stop-Device binding
}
$file = Get-Item -LiteralPath (Join-Path $dir.FullName $Source) -Force
if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -gt 64MB) {
  Stop-Device binding
}
$label = if ($Kind -eq 'word') { 'word-' + $Step } else { 'pdf' }
$dispatch = Get-Item -LiteralPath (Join-Path $dir.FullName ($label + '.dispatch.json'))
if ($dispatch.Length -gt 65536 -or ($dispatch.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Test-Path -LiteralPath (Join-Path $dir.FullName ($label + '.receipt.json')))) { Stop-Device binding }
$request = Get-Content -Raw -Encoding UTF8 -LiteralPath $dispatch.FullName | ConvertFrom-Json
if ($request.op -ne $Kind) { Stop-Device binding }
if ($Kind -eq 'word') {
  if ($request.step -ne $Step -or $Source -cne ('word.' + $request.detailId + '.' + $request.fileId + '.docx')) { Stop-Device binding }
} elseif ($Source -cne ('print.' + $request.detailId + '.' + $request.versionId + '.pdf')) { Stop-Device binding }
if ($Kind -eq 'word') { $receipt = Edit-Word $file.FullName }
else { $receipt = Print-Pdf $file.FullName (Join-Path $dir.FullName 'result.pdf') $request.expected.sheets }
$receipt | ConvertTo-Json -Depth 5 -Compress
