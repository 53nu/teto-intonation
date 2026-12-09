# Teto Intonation

p5.js 화면에서 한글 문장을 쓰고 선을 그리면 로컬 OpenUtau가 테토 음성으로 읽습니다.

[공개 사이트](https://53nu.github.io/teto-intonation/)에서 설치 없이 선 그리기와 말투 분류를 사용할 수 있습니다. 음성은 아래 설치를 마친 Mac에서 로컬 서버를 실행한 뒤, 공개 사이트의 **로컬 재생** 또는 **말투 예제**를 눌러 이어 들을 수 있습니다. 열린 로컬 탭에서 **재생**을 누르면 됩니다. 입력한 문장과 피치 정보는 로컬 탭으로 전달됩니다.

## 설치 및 실행

1. macOS 14 이상에서 Python 3.10 이상, Xcode Command Line Tools(`xcode-select --install`), [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)를 설치합니다.
2. [OpenUtau](https://github.com/openutau/OpenUtau/releases)를 `/Applications`에 설치합니다. [테토 공식 음원 페이지](https://kasaneteto.jp/utau/)에서 **OpenUTAU用 重音テト 日本語統合ライブラリー**를 내려받아 ZIP을 OpenUtau 창에 끌어다 놓습니다. 테토 음원과 공식 일러스트는 설치된 음원 폴더에서 읽습니다. 일러스트 원본은 [공식 소재 페이지](https://kasaneteto.jp/illust-logo/)에서도 확인할 수 있습니다.
3. macOS 시스템 설정의 읽기 음성에서 한국어 **Yuna**를 설치합니다. 터미널에서 `say -v Yuna '안녕'`으로 확인할 수 있습니다. [Apple 음성 설정 안내](https://support.apple.com/guide/mac-help/change-the-voice-your-mac-uses-to-speak-text-mchlp2290/mac)
4. 저장소를 받은 뒤 터미널에서 아래 명령을 실행합니다. `setup.sh`는 p5.js를 내려받고, 저장소에 포함된 Swift 대사 분석기를 빌드합니다.

   ```sh
   bash setup.sh
   python3 server.py --open
   ```

브라우저 주소는 `http://127.0.0.1:8787/`입니다. 이후에는 `사이트 열기.command`로도 실행할 수 있습니다. 첫 재생에서는 OpenUtau 렌더러를 빌드하므로 시간이 더 걸릴 수 있습니다. 다른 포트를 쓰려면 `python3 server.py --port 8788 --open`을 실행합니다.

## 사용법

- 중앙에 선을 그린 뒤 **재생**을 누르면, 그 선의 최고·최저를 기준으로 피치를 최대 ±9반음 보정합니다. 짧은 선은 빠르게, 긴 선은 느리게 읽으며 드래그 속도도 조금 반영합니다. **원본**으로 같은 대사의 기본 음성을 비교할 수 있습니다.
- 선을 그리면 최근접 이웃 분류기가 가장 가까운 말투를 글자로 표시합니다. **학습**에서 현재 선의 말투를 지정하면 예시가 브라우저에 저장되어 이후 분류에 쓰입니다.
- **말투 예제**에서 차분, 질문, 재촉, 망설임, 단호, 신남을 누르면 기본 곡선과 해당 말투 설정으로 예제 문장 ‘지금 같이 갈 거야’를 읽습니다. 망설임 예제는 ‘지금’ 뒤에 쉼을 넣습니다. 말투별로 손으로 정한 기본 곡선 3개를 분류에 쓰고, 예제 음성에는 그 곡선의 평균을 적용합니다.
- 테토 대사 변환기가 원문을 Yuna로 읽어 타이밍을 잡습니다. 최종 렌더링에서는 글자 수를 유지하며 연음, 구개음화, 비음화, 일부 거센소리 규칙을 음절에 반영한 뒤, OpenUtau가 그려진 피치로 WAV를 만듭니다. 한국어에만 있는 일부 소리는 테토 일본어 음원에서 근사합니다. 입 모양은 재생 음량에 반응합니다.

## 라이선스

- 이 저장소의 프로젝트 코드는 [GNU GPL v3.0](LICENSE)을 따릅니다.
- 카사네 테토 음원과 공식 일러스트는 공식 경로에서 별도로 설치합니다. 저장소에는 해당 음원, 일러스트, 합성 음성 파일이 포함되어 있지 않습니다. 캐릭터·음원에는 공식 이용 규정이 적용됩니다. 그림 크레딧은 線·小山乃舞世·TWINDRILL입니다. [테토 이용 가이드라인](https://kasaneteto.jp/guideline/)
- 설치 스크립트가 받는 **p5.js 1.11.3**은 GNU LGPL v2.1입니다. 별도 설치하는 **OpenUtau**는 MIT 라이선스입니다. [p5.js 소스](https://github.com/processing/p5.js/tree/v1.11.3) · [p5.js 라이선스 사본](public/vendor/p5-LICENSE.txt) · [OpenUtau 라이선스](https://github.com/openutau/OpenUtau/blob/master/LICENSE.txt)
