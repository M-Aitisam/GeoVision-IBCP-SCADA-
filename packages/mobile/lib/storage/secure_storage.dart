import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The session tokens, in Android's encrypted storage.
class SecureStorage {
  static const _storage = FlutterSecureStorage(aOptions: AndroidOptions(encryptedSharedPreferences: true));
  static const _access = 'access_token';
  static const _refresh = 'refresh_token';

  static Future<String?> readToken() => _storage.read(key: _access);

  /// Kept only so that logging out can end the session on the server.
  static Future<String?> readRefreshToken() => _storage.read(key: _refresh);

  static Future<void> save({required String accessToken, required String refreshToken}) async {
    await _storage.write(key: _access, value: accessToken);
    await _storage.write(key: _refresh, value: refreshToken);
  }

  static Future<void> clear() async {
    await _storage.delete(key: _access);
    await _storage.delete(key: _refresh);
  }
}
