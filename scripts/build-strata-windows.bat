@echo off
setlocal

REM Portable Windows CUDA build script for Strata (q4_lite geometry) + strata-vision.
REM Prerequisites:
REM   1. Visual Studio 2022 (Desktop development with C++)
REM   2. CUDA Toolkit (tested with CUDA 13.3; set CUDA_PATH if non-default)
REM   3. CMake >= 3.28 and Ninja on PATH
REM   4. Strata source cloned to %STUDIO_ROOT%\strata-src (e.g. niko1221/strata PR #8211)
REM
REM Optional overrides before running:
REM   set CUDA_ARCH=89          (89=RTX 40xx Ada, 86=RTX 30xx Ampere, 120=RTX 50xx Blackwell)
REM   set BUILD_JOBS=6          (parallel compiler threads)
REM   set SUBST_DRIVE=S:        (used to avoid spaces/apostrophes in nvcc include paths)

set "STUDIO_ROOT=%~dp0.."
for %%I in ("%STUDIO_ROOT%") do set "STUDIO_ROOT=%%~fI"
if "%CUDA_ARCH%"=="" set "CUDA_ARCH=89"
if "%BUILD_JOBS%"=="" set "BUILD_JOBS=6"
if "%SUBST_DRIVE%"=="" set "SUBST_DRIVE=S:"

if not exist "%STUDIO_ROOT%\strata-src\engine\CMakeLists.txt" (
  echo [ERROR] strata-src not found at "%STUDIO_ROOT%\strata-src".
  echo Clone https://github.com/niko1221/strata into strata-src first.
  exit /b 1
)

if "%CUDA_PATH%"=="" (
  for /d %%D in ("C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v*") do set "CUDA_PATH=%%D"
)
if not exist "%CUDA_PATH%\bin\nvcc.exe" (
  echo [ERROR] nvcc.exe not found. Set CUDA_PATH to your CUDA Toolkit directory.
  exit /b 1
)

set "VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
if not exist "%VCVARS%" set "VCVARS=C:\Program Files\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if not exist "%VCVARS%" (
  echo [ERROR] vcvars64.bat not found. Run from a Visual Studio x64 Native Tools Command Prompt.
  exit /b 1
)

call "%VCVARS%"
if errorlevel 1 exit /b 1

subst %SUBST_DRIVE% /D >nul 2>nul
subst %SUBST_DRIVE% "%STUDIO_ROOT%"
if errorlevel 1 exit /b 1

set "PATH=%CUDA_PATH%\bin;%PATH%"
set "SRC=%SUBST_DRIVE%\strata-src"

echo === [1/2] CONFIGURING STRATA Q4_LITE (CUDA sm_%CUDA_ARCH%) ===
cmake -G Ninja -S "%SRC%\engine" -B "%SUBST_DRIVE%\build-q4lite" ^
  -DCMAKE_BUILD_TYPE=Release ^
  -DSTRATA_ENABLE_CUDA=ON ^
  -DSTRATA_NATIVE_EXPERTS=ON ^
  -DSTRATA_BUILD_TESTS=OFF ^
  -DSTRATA_GEOMETRY=q4_lite ^
  -DCMAKE_CUDA_ARCHITECTURES=%CUDA_ARCH% ^
  -DCMAKE_C_COMPILER=cl ^
  -DCMAKE_CXX_COMPILER=cl ^
  -DCMAKE_CUDA_COMPILER="%CUDA_PATH%/bin/nvcc.exe" ^
  -DCUDAToolkit_ROOT="%CUDA_PATH%"
if errorlevel 1 (subst %SUBST_DRIVE% /D >nul 2>nul & exit /b 1)

echo === [1/2] BUILDING strata.exe ===
cmake --build "%SUBST_DRIVE%\build-q4lite" --target strata -j %BUILD_JOBS%
if errorlevel 1 (subst %SUBST_DRIVE% /D >nul 2>nul & exit /b 1)

echo === [2/2] CONFIGURING & BUILDING strata-vision.exe (CUDA sm_%CUDA_ARCH%) ===
cmake -G Ninja -S "%SRC%\terminal\tools\vision" -B "%SUBST_DRIVE%\build-vision" ^
  -DCMAKE_BUILD_TYPE=Release ^
  -DSTRATA_VISION_CUDA=ON ^
  -DCMAKE_CUDA_ARCHITECTURES=%CUDA_ARCH% ^
  -DCMAKE_C_COMPILER=cl ^
  -DCMAKE_CXX_COMPILER=cl ^
  -DCMAKE_CUDA_COMPILER="%CUDA_PATH%/bin/nvcc.exe" ^
  -DCUDAToolkit_ROOT="%CUDA_PATH%"
if errorlevel 1 (subst %SUBST_DRIVE% /D >nul 2>nul & exit /b 1)

cmake --build "%SUBST_DRIVE%\build-vision" --target strata-vision -j %BUILD_JOBS%
if errorlevel 1 (subst %SUBST_DRIVE% /D >nul 2>nul & exit /b 1)

mkdir "%SUBST_DRIVE%\bin" 2>nul
copy /y "%SUBST_DRIVE%\build-q4lite\strata.exe" "%SUBST_DRIVE%\bin\strata.exe" >nul
copy /y "%SUBST_DRIVE%\build-vision\bin\strata-vision.exe" "%SUBST_DRIVE%\bin\strata-vision.exe" >nul

echo === BUILD SUCCESS ===
dir "%SUBST_DRIVE%\bin\strata.exe" "%SUBST_DRIVE%\bin\strata-vision.exe"
subst %SUBST_DRIVE% /D >nul 2>nul
