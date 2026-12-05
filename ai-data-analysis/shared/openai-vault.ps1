param([switch]$Read)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$directory = Join-Path $env:LOCALAPPDATA 'AIDataAnalysis'
$target = Join-Path $directory 'openai-model.dpapi'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
if ($Read) {
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($target), $null, $scope)
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        [Console]::Write([Text.Encoding]::UTF8.GetString($bytes))
    } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
    exit
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = '4194 全局模型 · OpenAI 本机加密配置'
$form.ClientSize = New-Object Drawing.Size(440,218)
$form.StartPosition = 'CenterScreen'

function Add-Label($text,$y) {
    $label = New-Object Windows.Forms.Label
    $label.Text = $text
    $label.SetBounds(18,$y,408,22)
    $form.Controls.Add($label)
}
function Add-Field($y,$masked) {
    $field = New-Object Windows.Forms.TextBox
    $field.SetBounds(18,$y,400,27)
    $field.UseSystemPasswordChar = $masked
    $form.Controls.Add($field)
    return $field
}
Add-Label 'OpenAI 模型 ID' 12
$modelField = Add-Field 36 $false
Add-Label 'OpenAI API 密钥' 72
$keyField = Add-Field 96 $true
Add-Label '保存后仅当前 Windows 用户可解密。' 132
$save = New-Object Windows.Forms.Button
$save.Text = '加密保存'
$save.SetBounds(302,168,116,34)
$form.Controls.Add($save)
$form.AcceptButton = $save

$save.Add_Click({
    $model = $modelField.Text.Trim()
    $key = $keyField.Text.Trim()
    if (!$key -or $model -notmatch '^[a-zA-Z0-9_.:-]+$' -or $model -match '^(key_|sk[-_])' -or $model -ceq $key) {
        [Windows.Forms.MessageBox]::Show('请分别填写 OpenAI 模型 ID 和 API 密钥。') | Out-Null
        return
    }
    $tmp = $null
    try {
        $data = @{OPENAI_MODEL=$model;OPENAI_API_KEY=$key} | ConvertTo-Json -Compress
        $bytes = [Text.Encoding]::UTF8.GetBytes($data)
        try {
            $cipher = [Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope)
        } finally { [Array]::Clear($bytes,0,$bytes.Length) }
        [IO.Directory]::CreateDirectory($directory) | Out-Null
        $tmp = Join-Path $directory ([Guid]::NewGuid().ToString()+'.tmp')
        [IO.File]::WriteAllBytes($tmp,$cipher)
        if ([IO.File]::Exists($target)) {
            [IO.File]::Replace($tmp,$target,[NullString]::Value)
        } else {
            [IO.File]::Move($tmp,$target)
        }
        $keyField.Clear()
        [Windows.Forms.MessageBox]::Show('已加密保存，可在全局接入页验证模型访问。') | Out-Null
        $form.Close()
    } catch {
        [Windows.Forms.MessageBox]::Show('未能保存，请重试。') | Out-Null
    } finally {
        if ($tmp -and [IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
})
[void]$form.ShowDialog()
