# xmandel (Browser Port)

X11R6 の `contrib/programs/xmandel`（1994年、John L. Freeman / Cray Research Inc.）を、HTML5 Canvas + JavaScript へ忠実に移植したブラウザ版です。

## 特徴（オリジナルの再現）

- **X11R6 / Athena Widget (Xaw) + twm 風 UI**:
  - `mandel` / `mandelzoom` / `unzoom` / `redo` / `julia` / `clear` / `quit`
  - `increase iterations`（+256） / `reset iterations`（256）
  - 512×512 の描画領域（クロスヘアカーソル）と、下部の複素座標範囲表示（`x`, `y`）
- **マンデルブロート集合 (`mandel.c`)**:
  - 初期範囲 `-2.25 < x < 0.75`, `-1.5 < y < 1.5`
  - 正方形ラバーバンド選択によるズームとスタック式の `unzoom`
  - `redo` は画面をクリアせず上書き再計算（反復回数を増やした後の確認用）
- **ジュリア集合 (`julia.c`)**:
  - `julia` ボタン後にマンデルブロート領域内の点 $C = a + bi$ をクリックすると、別ウィンドウ（初期サイズ 256×256、移動・リサイズ可能）に `[-1.5, 1.5] × [-1.5, 1.5]` の範囲を上下対称スキャンラインで描画
- **8-bit PseudoColor カラーマップ**:
  - 反復回数 `i + bias (bias = 1)` の 8-bit インデックスによるカラーマッピング

## オリジナルソース

- X11R6 `contrib/programs/xmandel` (`xmandel.c`, `mandel.c`, `julia.c`, `xmandel.man`, `README`, `Imakefile`)
- Copyright (c) 1994 Cray Research Inc. / John L. Freeman (`jlf@cray.com`)
- ライセンスは [LICENSE](LICENSE) を参照してください。
