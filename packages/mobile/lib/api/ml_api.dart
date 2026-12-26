import 'dio_client.dart';

/// The drought forecast endpoint.
///
/// The backend answers 403 here to a field officer (app/core/deps.py), so the
/// dashboard does not use it: the same forecast is part of /officer/overview.
class MlApi {
  static Future<Map<String, dynamic>> predict(String regionId) =>
      DioClient.get('/ml/predict/${Uri.encodeComponent(regionId)}');
}
