{
  description = "rss-feed-notify の開発環境";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
      in
      {
        # C コンパイラ（gcc など）は使わないので、mkShellNoCC にする（CI でキャッシュする Nix ストアが小さくなる）
        devShells.default = pkgs.mkShellNoCC {
          packages = with pkgs; [
            # CLI（scripts/*.ts）を tsx などを入れずに node で直接動かすため、型の除去が既定で有効な 24 にする
            # メジャーバージョンを変えるときは、.github/actions/terraform/action.yml の node-version も合わせる
            nodejs_24
            pre-commit
            # GitHub Actions のワークフローのチェック（nixpkgs の actionlint は shellcheck を同梱している）
            actionlint
            # 秘密情報の検査（pre-commit と CI で使う）
            gitleaks
            # Terraform のファイル構成の検査（pre-commit の terraform-file-layout）
            conftest
            # terraform は unfree でビルド済みのものがなく、ソースからのビルドに時間がかかるので入れない（別に入れる）
          ];

          # 開発環境に入ったときに、pre-commit のフックを入れる（入っていれば何もしない）
          shellHook = ''
            pre-commit install
          '';
        };
      }
    );
}
