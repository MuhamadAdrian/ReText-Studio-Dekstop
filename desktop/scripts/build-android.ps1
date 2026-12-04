param(
    [Parameter(Mandatory)] [string] $SdkRoot,
    [Parameter(Mandatory)] [string] $NdkRoot
)
$ErrorActionPreference = 'Stop'
$desktop = Split-Path $PSScriptRoot
$tauri = Join-Path $desktop 'src-tauri'
$build = Join-Path $tauri 'target/android-build'
$patched = Join-Path $build 'whisper-rs-sys'
$configDir = Join-Path $desktop '.cargo'
$config = Join-Path $configDir 'config.toml'
$override = 'paths = ["src-tauri/target/android-build/whisper-rs-sys"]'
$env:ANDROID_HOME = (Resolve-Path -LiteralPath $SdkRoot).Path
$env:NDK_HOME = (Resolve-Path -LiteralPath $NdkRoot).Path
$env:WHISPER_DONT_GENERATE_BINDINGS = '1'
$env:GGML_NATIVE = 'OFF'
$env:CMAKE_GENERATOR = 'Ninja'
Get-Command ninja -ErrorAction Stop | Out-Null

Push-Location $desktop
$createdConfig = $false
try {
    if (Test-Path -LiteralPath $config) {
        if ((Get-Content -LiteralPath $config -Raw).Trim() -ne $override) {
            throw "Cargo config already exists at $config. Preserve it and add the Android override in a separate checkout."
        }
    }
    New-Item -ItemType Directory -Path $build, $configDir -Force | Out-Null
    if (!(Test-Path -LiteralPath $patched)) {
        $registry = if ($env:CARGO_HOME) { Join-Path $env:CARGO_HOME 'registry/src' } else { Join-Path $env:USERPROFILE '.cargo/registry/src' }
        cargo fetch --locked --manifest-path (Join-Path $tauri 'Cargo.toml') --target aarch64-linux-android --target x86_64-linux-android
        if ($LASTEXITCODE) { throw 'Cargo dependency fetch failed.' }
        $source = Get-ChildItem -LiteralPath $registry -Directory |
            ForEach-Object { Join-Path $_.FullName 'whisper-rs-sys-0.15.0' } |
            Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if (!$source) { throw 'Whisper build source version 0.15.0 is missing.' }
        Copy-Item -LiteralPath $source -Destination $patched -Recurse
    }
    $buildRs = Join-Path $patched 'build.rs'
    $sourceCode = [IO.File]::ReadAllText($buildRs)
    # The upstream build script checks the host before adding Windows-only flags.
    $fixed = $sourceCode -replace 'if cfg!\(target_os = "windows"\) \{(?=\r?\n\s*config\.cxxflag\("/utf-8"\))', 'if target.contains("windows") {'
    if (!$fixed.Contains('if target.contains("windows")')) { throw 'The expected Whisper build code was not found.' }
    [IO.File]::WriteAllText($buildRs, $fixed)
    if (!(Test-Path -LiteralPath $config)) {
        [IO.File]::WriteAllText($config, $override)
        $createdConfig = $true
    }

    $androidCmake = (Join-Path $env:NDK_HOME 'build/cmake/android.toolchain.cmake').Replace('\', '/')
    foreach ($target in @(@('aarch64_linux_android','arm64-v8a'), @('x86_64_linux_android','x86_64'))) {
        $cmake = Join-Path $build ($target[0] + '.cmake')
        [IO.File]::WriteAllLines($cmake, @("set(ANDROID_ABI $($target[1]))", 'set(ANDROID_PLATFORM android-29)', ('include("' + $androidCmake + '")')))
        Set-Item -Path "Env:CMAKE_TOOLCHAIN_FILE_$($target[0])" -Value $cmake
    }
    $env:TAURI_ANDROID_PROJECT_PATH=(Join-Path $tauri 'gen/android')
    $env:TAURI_ANDROID_PACKAGE_UNESCAPED='com.retext.studio'
    $env:WRY_ANDROID_PACKAGE='com.retext.studio'
    $env:WRY_ANDROID_LIBRARY='re_text_desktop'
    $env:WRY_ANDROID_KOTLIN_FILES_OUT_DIR=Join-Path $env:TAURI_ANDROID_PROJECT_PATH 'app/src/main/java/com/retext/studio/generated'
    $llvm=Join-Path $env:NDK_HOME 'toolchains/llvm/prebuilt/windows-x86_64/bin'
    New-Item -ItemType Directory -Path $env:WRY_ANDROID_KOTLIN_FILES_OUT_DIR -Force | Out-Null
    pnpm build
    if ($LASTEXITCODE) { throw "Frontend build failed." }
    foreach($abi in @(@('x86_64-linux-android','x86_64'),@('aarch64-linux-android','arm64-v8a'))){
      $target=$abi[0]
      $key=$target.Replace('-', '_')
      $cargoTarget = $key.ToUpperInvariant()
      Set-Item -Path "Env:CARGO_TARGET_${cargoTarget}_LINKER" -Value (Join-Path $llvm 'clang.exe')
      Set-Item -Path "Env:CARGO_TARGET_${cargoTarget}_RUSTFLAGS" -Value "-Clink-arg=--target=${target}29"
      Set-Item -Path "Env:CC_$key" -Value (Join-Path $llvm 'clang.exe')
      Set-Item -Path "Env:CXX_$key" -Value (Join-Path $llvm 'clang++.exe')
      Set-Item -Path "Env:AR_$key" -Value (Join-Path $llvm 'llvm-ar.exe')
      Set-Item -Path "Env:CFLAGS_$key" -Value "--target=${target}29"
      Set-Item -Path "Env:CXXFLAGS_$key" -Value "--target=${target}29"
      cargo rustc --manifest-path src-tauri/Cargo.toml --release --target $target --lib -- -C opt-level=1
      if ($LASTEXITCODE) { throw "Native build failed for $target." }
      $native = "src-tauri/gen/android/app/src/main/jniLibs/$($abi[1])"
      New-Item -ItemType Directory -Path $native -Force | Out-Null
      $shared = Join-Path $env:NDK_HOME "toolchains/llvm/prebuilt/windows-x86_64/sysroot/usr/lib/$target/libc++_shared.so"
      Copy-Item -LiteralPath $shared -Destination $native -Force
      Copy-Item -LiteralPath "src-tauri/target/$target/release/libre_text_desktop.so" -Destination $native -Force
    }
    Push-Location 'src-tauri/gen/android'
    try{
      .\gradlew.bat :app:assembleUniversalRelease '-PabiList=arm64-v8a,x86_64' '-ParchList=arm64,x86_64' '-PtargetList=aarch64,x86_64' -x :app:rustBuildArm64Release -x :app:rustBuildX86_64Release --console=plain
      if ($LASTEXITCODE) { throw "Gradle APK assembly failed." }
    } finally{Pop-Location}
} finally {
    if ($createdConfig) { Remove-Item -LiteralPath $config }
    Pop-Location
}
